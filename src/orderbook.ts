/* node:coverage ignore next - Don't know why first and last line of each file count as uncovered */
import BigNumber from "bignumber.js";
import { CustomError, ERROR, type OrderBookError } from "./errors";
import {
	type LimitOrder,
	OrderFactory,
	type StopLimitOrder,
	type StopMarketOrder,
} from "./order";
import type { OrderQueue } from "./orderqueue";
import { OrderSide } from "./orderside";
import { StopBook } from "./stopbook";
import {
	type CreateOrderOptions,
	type ICancelOrder,
	type ILimitOrder,
	type IOrder,
	type IProcessOrder,
	type JournalLog,
	type LimitOrderOptions,
	type MarketOrderOptions,
	type OCOOrderOptions,
	type OrderBookOptions,
	OrderType,
	type OrderUpdatePrice,
	type OrderUpdateSize,
	Side,
	type Snapshot,
	type SnapshotInput,
	type SnapshotLimitOrder,
	type StopLimitOrderOptions,
	type StopMarketOrderOptions,
	type StopOrder,
	TimeInForce,
} from "./types";

const validTimeInForce = Object.values(TimeInForce);
type SnapshotLimitOrderInput = SnapshotInput["bids"][number]["orders"][number];
type SnapshotStopOrderInput =
	SnapshotInput["stopBook"]["bids"][number]["orders"][number];

export class OrderBook {
	private orders: { [key: string]: LimitOrder } = {};
	private _lastOp = 0;
	private _marketPrice = BigNumber(0);
	private readonly bids: OrderSide;
	private readonly asks: OrderSide;
	private readonly allowLegacySnapshot: boolean;
	private readonly enableJournaling: boolean;
	private readonly stopBook: StopBook;
	private readonly experimentalConditionalOrders: boolean;
	/**
	 * Creates an instance of OrderBook.
	 * @param {OrderBookOptions} [options={}] - Options for configuring the order book.
	 * @param {JournalLog} [options.snapshot] - The orderbook snapshot will be restored before processing any journal logs, if any.
	 * @param {JournalLog} [options.journal] - Array of journal logs (optional).
	 * @param {boolean} [options.allowLegacySnapshot=false] - Explicitly accept non-empty legacy limit-only snapshots with legacy defaults.
	 * @param {boolean} [options.enableJournaling=false] - Flag to enable journaling. Default to false
	 * @param {boolean} [options.experimentalConditionalOrders=false] - Flag to enable experimental Conditional Order (Stop Market, Stop Limit and OCO orders). Default to false
	 */
	constructor({
		snapshot,
		journal,
		allowLegacySnapshot = false,
		enableJournaling = false,
		experimentalConditionalOrders = false,
	}: OrderBookOptions = {}) {
		this.bids = new OrderSide(Side.BUY);
		this.asks = new OrderSide(Side.SELL);
		this.allowLegacySnapshot = allowLegacySnapshot;
		this.enableJournaling = enableJournaling;
		this.stopBook = new StopBook();
		this.experimentalConditionalOrders = experimentalConditionalOrders;
		// First restore from orderbook snapshot
		if (snapshot != null) {
			this.restoreSnapshot(snapshot);
		}
		// Than replay from journal log
		if (journal != null) {
			if (!Array.isArray(journal)) throw CustomError(ERROR.INVALID_JOURNAL_LOG);
			// If a snapshot is available be sure to remove logs before the last restored operation
			if (snapshot != null && snapshot.lastOp > 0) {
				journal = journal.filter((log) => log.opId > snapshot.lastOp);
			}
			this.replayJournal(journal);
		}
	}

	// Getter for the market price
	get marketPrice(): BigNumber {
		return this._marketPrice;
	}

	// Getter for the lastOp
	get lastOp(): number {
		return this._lastOp;
	}
	/**
	 * Create new order. See {@link CreateOrderOptions} for details.
	 *
	 * @param options
	 * @param options.type - `limit` | `market` | 'stop_limit' | 'stop_market' | 'oco'
	 * @param options.side - `sell` or `buy`
	 * @param options.size - How much of currency you want to trade in units of base currency
	 * @param options.price - The price at which the order is to be fullfilled, in units of the quote currency. Param only for limit order
	 * @param options.orderID - Unique order ID. Param only for limit order
	 * @param options.postOnly - Can be used with 'limit' order and when it's `true` the order will be rejected if immediately matches and trades as a taker. Default is `false`
	 * @param options.stopPrice - The price at which the order will be triggered. Used with `stop_limit` and `stop_market` order.
	 * @param options.stopLimitPrice - The price at which the order will be triggered. Used with `stop_limit` and `stop_market` order.
	 * @param options.timeInForce - Time-in-force supported are: `GTC` (default), `FOK`, `IOC`. Param only for limit order
	 * @param options.stopLimitTimeInForce - Time-in-force supported are: `GTC` (default), `FOK`, `IOC`. Param only for limit order
	 * @returns An object with the result of the processed order or an error. See {@link IProcessOrder} for the returned data structure
	 */
	public createOrder(options: CreateOrderOptions): IProcessOrder {
		switch (options.type) {
			case OrderType.MARKET:
				return this.market(options);
			case OrderType.LIMIT:
				return this.limit(options);
			case OrderType.STOP_MARKET:
				return this.stopMarket(options);
			case OrderType.STOP_LIMIT:
				return this.stopLimit(options);
			case OrderType.OCO:
				return this.oco(options);
			default:
				return {
					done: [],
					activated: [],
					partial: null,
					partialQuantityProcessed: BigNumber(0),
					quantityLeft: BigNumber(0),
					err: CustomError(ERROR.INVALID_ORDER_TYPE),
				};
		}
	}

	/**
	 * Create a market order. See {@link MarketOrderOptions} for details.
	 *
	 * @param options
	 * @param options.side - `sell` or `buy`
	 * @param options.size - How much of currency you want to trade in units of base currency
	 * @returns An object with the result of the processed order or an error. See {@link IProcessOrder} for the returned data structure
	 */
	public market(options: MarketOrderOptions): IProcessOrder {
		const response = this._market(options);
		if (this.enableJournaling && response.err === null) {
			response.log = {
				opId: ++this._lastOp,
				ts: Date.now(),
				op: "m",
				o: options,
			};
		}
		return response;
	}

	/**
	 * Create a stop market order. See {@link StopMarketOrderOptions} for details.
	 *
	 * @param options
	 * @param options.side - `sell` or `buy`
	 * @param options.size - How much of currency you want to trade in units of base currency
	 * @param options.stopPrice - The price at which the order will be triggered.
	 * @returns An object with the result of the processed order or an error. See {@link IProcessOrder} for the returned data structure
	 */
	public stopMarket = (options: StopMarketOrderOptions): IProcessOrder => {
		/* node:coverage ignore next 4 - We don't need test for this */
		if (!this.experimentalConditionalOrders)
			throw new Error(
				"In order to use conditional orders you need to instantiate the order book with the `experimentalConditionalOrders` option set to true",
			);
		const response = this._stopMarket(options);
		if (this.enableJournaling && response.err === null) {
			response.log = {
				opId: ++this._lastOp,
				ts: Date.now(),
				op: "sm",
				o: options,
			};
		}
		return response;
	};

	/**
	 * Create a limit order. See {@link LimitOrderOptions} for details.
	 *
	 * @param options
	 * @param options.side - `sell` or `buy`
	 * @param options.id - Unique order ID
	 * @param options.size - How much of currency you want to trade in units of base currency
	 * @param options.price - The price at which the order is to be fullfilled, in units of the quote currency
	 * @param options.postOnly - When `true` the order will be rejected if immediately matches and trades as a taker. Default is `false`
	 * @param options.timeInForce - Time-in-force type supported are: GTC, FOK, IOC. Default is GTC
	 * @returns An object with the result of the processed order or an error. See {@link IProcessOrder} for the returned data structure
	 */
	public limit(options: LimitOrderOptions): IProcessOrder {
		const response = this._limit(options);
		if (this.enableJournaling && response.err === null) {
			response.log = {
				opId: ++this._lastOp,
				ts: Date.now(),
				op: "l",
				o: options,
			};
		}
		return response;
	}

	/**
	 * Create a stop limit order. See {@link StopLimitOrderOptions} for details.
	 *
	 * @param options
	 * @param options.side - `sell` or `buy`
	 * @param options.id - Unique order ID
	 * @param options.size - How much of currency you want to trade in units of base currency
	 * @param options.price - The price at which the order is to be fullfilled, in units of the quote currency
	 * @param options.stopPrice - The price at which the order will be triggered.
	 * @param options.timeInForce - Time-in-force type supported are: GTC, FOK, IOC. Default is GTC
	 * @returns An object with the result of the processed order or an error. See {@link IProcessOrder} for the returned data structure
	 */
	public stopLimit = (options: StopLimitOrderOptions): IProcessOrder => {
		/* node:coverage ignore next 4 - We don't need test for this */
		if (!this.experimentalConditionalOrders)
			throw new Error(
				"In order to use conditional orders you need to instantiate the order book with the `experimentalConditionalOrders` option set to true",
			);
		const response = this._stopLimit(options);
		if (this.enableJournaling && response.err === null) {
			response.log = {
				opId: ++this._lastOp,
				ts: Date.now(),
				op: "sl",
				o: options,
			};
		}
		return response;
	};

	/**
	 * Create an OCO (One-Cancels-the-Other) order.
	 * OCO order combines a `stop_limit` order and a `limit` order, where if stop price
	 * is triggered or limit order is fully or partially fulfilled, the other is canceled.
	 * Both orders have the same `side` and `size`. If you cancel one of the orders, the
	 * entire OCO order pair will be canceled.
	 *
	 * For BUY orders the `stopPrice` must be above the current price and the `price` below the current price
	 * For SELL orders the `stopPrice` must be below the current price and the `price` above the current price
	 *
	 * See {@link OCOOrderOptions} for details.
	 *
	 * @param options
	 * @param options.side - `sell` or `buy`
	 * @param options.id - Unique order ID
	 * @param options.size - How much of currency you want to trade in units of base currency
	 * @param options.price - The price of the `limit` order at which the order is to be fullfilled, in units of the quote currency
	 * @param options.stopPrice - The price at which the `stop_limit` order will be triggered.
	 * @param options.stopLimitPrice - The price of the `stop_limit` order at which the order is to be fullfilled, in units of the quote currency.
	 * @param options.timeInForce - Time-in-force of the `limit` order. Type supported are: GTC, FOK, IOC. Default is GTC
	 * @param options.stopLimitTimeInForce - Time-in-force of the `stop_limit` order. Type supported are: GTC, FOK, IOC. Default is GTC
	 * @returns An object with the result of the processed order or an error. See {@link IProcessOrder} for the returned data structure
	 */
	public oco = (options: OCOOrderOptions): IProcessOrder => {
		/* node:coverage ignore next 4 - We don't need test for this */
		if (!this.experimentalConditionalOrders)
			throw new Error(
				"In order to use conditional orders you need to instantiate the order book with the `experimentalConditionalOrders` option set to true",
			);
		const response = this._oco(options);
		if (this.enableJournaling && response.err === null) {
			response.log = {
				opId: ++this._lastOp,
				ts: Date.now(),
				op: "oco",
				o: options,
			};
		}
		return response;
	};

	/**
	 * Modify an existing order with given ID. When an order is modified by price or quantity,
	 * it will be deemed as a new entry. Under the price-time-priority algorithm, orders are
	 * prioritized according to their order price and order time. Hence, the latest orders
	 * will be placed at the back of the matching order queue.
	 *
	 * @param orderID - The ID of the order to be modified
	 * @param orderUpdate - An object with the modified size and/or price of an order. The shape of the object is `{size, price}`.
	 * @returns An object with the result of the processed order or an error
	 */
	public modify = (
		orderID: string,
		orderUpdate: OrderUpdatePrice | OrderUpdateSize,
	): IProcessOrder => {
		const order = this.orders[orderID];
		if (order === undefined) {
			return {
				done: [],
				activated: [],
				partial: null,
				partialQuantityProcessed: BigNumber(0),
				quantityLeft: BigNumber(0),
				err: CustomError(ERROR.ORDER_NOT_FOUND),
			};
		}
		if (orderUpdate?.price !== undefined || orderUpdate?.size !== undefined) {
			const newPrice = orderUpdate.price ?? order.price;
			const newSize = orderUpdate.size ?? order.size;
			if (
				this.validPositiveNumber(newPrice) &&
				this.validPositiveNumber(newSize)
			) {
				const response = this.getProcessOrderResponse(newSize);
				if (order.ocoStopPrice !== undefined) {
					this.stopBook.remove(order.side, order.id, order.ocoStopPrice);
				}
				this._cancelOrder(order.id, true);
				this.createLimitOrder(
					response,
					order.side,
					order.id,
					newSize,
					newPrice,
					order.postOnly,
					TimeInForce.GTC,
				);
				if (this.enableJournaling) {
					response.log = {
						opId: ++this._lastOp,
						ts: Date.now(),
						op: "u",
						o: { orderID, orderUpdate },
					};
				}
				return response;
			}
		}
		// Missing one of price and/or size, or the provided ones are not greater than zero
		return {
			done: [],
			activated: [],
			partial: null,
			partialQuantityProcessed: BigNumber(0),
			quantityLeft: orderUpdate?.size ?? BigNumber(0),
			err: CustomError(ERROR.INVALID_PRICE_OR_QUANTITY),
		};
	};

	/**
	 * Remove an existing order with given ID from the order book
	 *
	 * @param orderID - The ID of the order to be removed
	 * @returns The removed order if exists or `undefined`
	 */
	public cancel = (orderID: string): ICancelOrder | undefined => {
		return this._cancelOrder(orderID);
	};

	/**
	 * Get an existing order with the given ID
	 *
	 * @param orderID - The ID of the order to be returned
	 * @returns The order if exists or `undefined`
	 */
	public order = (orderID: string): ILimitOrder | undefined => {
		return this.orders[orderID]?.toObject();
	};

	// Returns price levels and volume at price level
	public depth = (): [
		Array<[BigNumber, BigNumber]>,
		Array<[BigNumber, BigNumber]>,
	] => {
		const asks: Array<[BigNumber, BigNumber]> = [];
		const bids: Array<[BigNumber, BigNumber]> = [];
		this.asks
			.priceTree()
			.forEach((levelPrice: BigNumber, level: OrderQueue) => {
				asks.push([levelPrice, level.volume()]);
			});
		this.bids
			.priceTree()
			.forEach((levelPrice: BigNumber, level: OrderQueue) => {
				bids.push([levelPrice, level.volume()]);
			});
		return [asks, bids];
	};

	public toString = (): string => {
		/* node:coverage ignore next - Don't know what is the uncovered branch here */
		return `${this.asks.toString()}\r\n------------------------------------${this.bids.toString()}`;
	};

	// Returns total market price for requested quantity
	// if err is not null price returns total price of all levels in side
	public calculateMarketPrice = (
		side: Side,
		size: BigNumber,
	): {
		price: BigNumber;
		err: null | OrderBookError;
	} => {
		let price = BigNumber(0);
		let err = null;
		let level: OrderQueue | undefined;
		let iter: (price: BigNumber) => OrderQueue | undefined;
		let quantity = size;

		if (side === Side.BUY) {
			level = this.asks.minPriceQueue();
			iter = this.asks.greaterThan;
		} else {
			level = this.bids.maxPriceQueue();
			iter = this.bids.lowerThan;
		}

		while (quantity.isGreaterThan(0) && level !== undefined) {
			const levelVolume = level.volume();
			const levelPrice = level.price();
			if (this.greaterThanOrEqual(quantity, levelVolume)) {
				price = price.plus(levelPrice.multipliedBy(levelVolume));
				quantity = quantity.minus(levelVolume);
				level = iter(levelPrice);
			} else {
				price = price.plus(levelPrice.multipliedBy(quantity));
				quantity = BigNumber(0);
			}
		}

		if (quantity.isGreaterThan(0)) {
			err = CustomError(ERROR.INSUFFICIENT_QUANTITY);
		}

		return { price, err };
	};

	public snapshot = (): Snapshot => {
		const bids: Array<{ price: BigNumber; orders: SnapshotLimitOrder[] }> = [];
		const asks: Array<{ price: BigNumber; orders: SnapshotLimitOrder[] }> = [];
		const serializeOrder = (order: LimitOrder): SnapshotLimitOrder => ({
			...order.toObject(),
			postOnly: order.postOnly,
			...(order.ocoStopPrice !== undefined
				? { ocoStopPrice: order.ocoStopPrice }
				: {}),
		});
		this.bids.priceTree().forEach((price: BigNumber, orders: OrderQueue) => {
			bids.push({ price, orders: orders.toArray().map(serializeOrder) });
		});
		this.asks.priceTree().forEach((price: BigNumber, orders: OrderQueue) => {
			asks.push({ price, orders: orders.toArray().map(serializeOrder) });
		});
		const stopBook = this.stopBook.snapshot();
		return {
			bids,
			asks,
			stopBook,
			marketPrice: this._marketPrice,
			ts: Date.now(),
			lastOp: this._lastOp,
		};
	};

	private readonly _market = (
		options: MarketOrderOptions,
		incomingResponse?: IProcessOrder,
	): IProcessOrder => {
		const response = incomingResponse ?? this.validateMarketOrder(options);
		if (response.err !== null) return response;

		let quantityToTrade = options.size;
		let iter: () => OrderQueue | undefined;
		let sideToProcess: OrderSide;
		if (options.side === Side.BUY) {
			iter = this.asks.minPriceQueue;
			sideToProcess = this.asks;
		} else {
			iter = this.bids.maxPriceQueue;
			sideToProcess = this.bids;
		}
		const priceBefore = this._marketPrice;
		while (
			quantityToTrade.isGreaterThan(0) &&
			sideToProcess.len().isGreaterThan(0)
		) {
			// if sideToProcess.len > 0 it is not necessary to verify that bestPrice exists
			const bestPrice = iter() as OrderQueue;
			const { done, partial, partialQuantityProcessed, quantityLeft } =
				this.processQueue(bestPrice, quantityToTrade);
			response.done = response.done.concat(done);
			response.partial = partial;
			response.partialQuantityProcessed = partialQuantityProcessed;
			quantityToTrade = quantityLeft;
		}
		response.quantityLeft = quantityToTrade;

		this.executeConditionalOrder(options.side, priceBefore, response);

		return response;
	};

	private readonly _limit = (
		options: LimitOrderOptions & { ocoStopPrice?: BigNumber },
		incomingResponse?: IProcessOrder,
	): IProcessOrder => {
		const response = incomingResponse ?? this.validateLimitOrder(options);
		if (response.err !== null) return response;
		this.createLimitOrder(
			response,
			options.side,
			options.id,
			options.size,
			options.price,
			options.postOnly ?? false,
			options.timeInForce ?? TimeInForce.GTC,
			options.ocoStopPrice,
		);
		return response;
	};

	private readonly _stopMarket = (
		options: StopMarketOrderOptions,
	): IProcessOrder => {
		const response = this.validateMarketOrder(options);
		if (response.err !== null) return response;
		if (!this.validPositiveNumber(options.stopPrice)) {
			response.err = CustomError(ERROR.INVALID_CONDITIONAL_ORDER);
			return response;
		}
		const stopMarket = OrderFactory.createOrder({
			...options,
			type: OrderType.STOP_MARKET,
		});
		return this._stopOrder(stopMarket, response);
	};

	private readonly _stopLimit = (
		options: StopLimitOrderOptions,
	): IProcessOrder => {
		const response = this.validateLimitOrder(options);
		if (response.err !== null) return response;
		if (!this.validPositiveNumber(options.stopPrice)) {
			response.err = CustomError(ERROR.INVALID_CONDITIONAL_ORDER);
			return response;
		}
		const stopLimit = OrderFactory.createOrder({
			...options,
			type: OrderType.STOP_LIMIT,
			timeInForce: options.timeInForce ?? TimeInForce.GTC,
		});
		return this._stopOrder(stopLimit, response);
	};

	private readonly _oco = (options: OCOOrderOptions): IProcessOrder => {
		const response = this.validateLimitOrder(options);
		/* node:coverage ignore next - Already validated with limit test */
		if (response.err !== null) return response;
		if (
			!this.validPositiveNumber(options.stopPrice) ||
			!this.validPositiveNumber(options.stopLimitPrice)
		) {
			response.err = CustomError(ERROR.INVALID_CONDITIONAL_ORDER);
			return response;
		}
		if (this.validateOCOOrder(options)) {
			// We use the same ID for Stop Limit and Limit Order, since
			// we check only on limit order for duplicated ids
			this._limit(
				{
					id: options.id,
					side: options.side,
					size: options.size,
					price: options.price,
					postOnly: options.postOnly,
					timeInForce: options.timeInForce,
				},
				response,
			);
			/* node:coverage ignore next - Already validated with limit test */
			if (response.err !== null) return response;
			const restingLimit = this.orders[options.id];
			if (restingLimit === undefined || !restingLimit.takerQty.isZero()) {
				return response;
			}
			const linkedLimit = OrderFactory.createOrder({
				...restingLimit.toObject(),
				postOnly: restingLimit.postOnly,
				ocoStopPrice: options.stopPrice,
			});
			const side = options.side === Side.BUY ? this.bids : this.asks;
			side.remove(restingLimit);
			this.orders[options.id] = side.append(linkedLimit);

			const stopLimit = OrderFactory.createOrder({
				type: OrderType.STOP_LIMIT,
				id: options.id,
				side: options.side,
				size: options.size,
				price: options.stopLimitPrice,
				stopPrice: options.stopPrice,
				timeInForce: options.stopLimitTimeInForce ?? TimeInForce.GTC,
				isOCO: true,
			});
			this.stopBook.add(stopLimit);
			response.done.push(stopLimit.toObject());
		} else {
			response.err = CustomError(ERROR.INVALID_CONDITIONAL_ORDER);
		}
		return response;
	};

	private readonly _stopOrder = (
		stopOrder: StopMarketOrder | StopLimitOrder,
		response: IProcessOrder,
	): IProcessOrder => {
		if (this.stopBook.validConditionalOrder(this._marketPrice, stopOrder)) {
			this.stopBook.add(stopOrder);
			response.done.push(stopOrder.toObject());
		} else {
			response.err = CustomError(ERROR.INVALID_CONDITIONAL_ORDER);
		}
		return response;
	};

	private readonly restoreSnapshot = (snapshot: SnapshotInput): void => {
		const hasOwn = (value: object, property: string): boolean =>
			Object.prototype.hasOwnProperty.call(value, property);
		const parseNumber = (value: unknown): BigNumber => {
			try {
				const parsed = BigNumber(value as BigNumber.Value);
				if (parsed.isFinite()) return parsed;
			} catch {
				// Handled by the common invalid-snapshot error below.
			}
			throw CustomError(ERROR.INVALID_SNAPSHOT);
		};
		const hasMarketPrice = Object.prototype.hasOwnProperty.call(
			snapshot,
			"marketPrice",
		);
		const limitOrders = [...snapshot.bids, ...snapshot.asks].flatMap(
			(level) => level.orders,
		);
		const stopOrders = [
			...(snapshot.stopBook?.bids ?? []),
			...(snapshot.stopBook?.asks ?? []),
		].flatMap((level) => level.orders);
		if (!hasMarketPrice) {
			const hasSnapshotOnlyState = limitOrders.some(
				(order) => hasOwn(order, "postOnly") || hasOwn(order, "ocoStopPrice"),
			);
			if (
				this.experimentalConditionalOrders ||
				stopOrders.length > 0 ||
				hasSnapshotOnlyState ||
				(limitOrders.length > 0 && !this.allowLegacySnapshot)
			) {
				throw CustomError(ERROR.INVALID_SNAPSHOT);
			}
		} else {
			if (snapshot.marketPrice == null) {
				throw CustomError(ERROR.INVALID_SNAPSHOT);
			}
			const marketPrice = parseNumber(snapshot.marketPrice);
			if (marketPrice.isLessThan(0)) {
				throw CustomError(ERROR.INVALID_SNAPSHOT);
			}
			this._marketPrice = marketPrice;

			const limitLinks = new Set<string>();
			for (const order of limitOrders) {
				if (
					!hasOwn(order, "postOnly") ||
					!("postOnly" in order) ||
					typeof order.postOnly !== "boolean"
				) {
					throw CustomError(ERROR.INVALID_SNAPSHOT);
				}
				if ("ocoStopPrice" in order && order.ocoStopPrice !== undefined) {
					const stopPrice = parseNumber(order.ocoStopPrice);
					if (!stopPrice.isGreaterThan(0)) {
						throw CustomError(ERROR.INVALID_SNAPSHOT);
					}
					const key = `${order.id}\0${order.side}\0${stopPrice.toString()}`;
					if (limitLinks.has(key)) throw CustomError(ERROR.INVALID_SNAPSHOT);
					limitLinks.add(key);
				}
			}

			const stopLinks = new Set<string>();
			for (const order of stopOrders) {
				if (order.type !== OrderType.STOP_LIMIT) continue;
				if (!("isOCO" in order) || typeof order.isOCO !== "boolean") {
					throw CustomError(ERROR.INVALID_SNAPSHOT);
				}
				if (!order.isOCO) continue;
				const stopPrice = parseNumber(order.stopPrice);
				const key = `${order.id}\0${order.side}\0${stopPrice.toString()}`;
				if (stopLinks.has(key)) throw CustomError(ERROR.INVALID_SNAPSHOT);
				stopLinks.add(key);
			}
			if (
				limitLinks.size !== stopLinks.size ||
				Array.from(limitLinks).some((key) => !stopLinks.has(key))
			) {
				throw CustomError(ERROR.INVALID_SNAPSHOT);
			}
		}

		const restoreLimitOrder = (order: SnapshotLimitOrderInput): LimitOrder => {
			const ocoStopPrice =
				"ocoStopPrice" in order ? order.ocoStopPrice : undefined;
			const size = parseNumber(order.size);
			const origSize = parseNumber(order.origSize);
			const price = parseNumber(order.price);
			const makerQty = parseNumber(order.makerQty);
			const takerQty = parseNumber(order.takerQty);
			if (
				!size.isGreaterThan(0) ||
				!origSize.isGreaterThan(0) ||
				!price.isGreaterThan(0) ||
				makerQty.isLessThan(0) ||
				takerQty.isLessThan(0)
			) {
				throw CustomError(ERROR.INVALID_SNAPSHOT);
			}
			return OrderFactory.createOrder({
				id: order.id,
				type: OrderType.LIMIT,
				side: order.side,
				size,
				origSize,
				price,
				time: order.time,
				timeInForce: order.timeInForce,
				makerQty,
				takerQty,
				...("postOnly" in order ? { postOnly: order.postOnly } : {}),
				...(ocoStopPrice !== undefined
					? { ocoStopPrice: BigNumber(ocoStopPrice) }
					: {}),
			});
		};
		const restoreStopOrder = (order: SnapshotStopOrderInput): StopOrder => {
			const size = parseNumber(order.size);
			const stopPrice = parseNumber(order.stopPrice);
			if (!size.isGreaterThan(0) || !stopPrice.isGreaterThan(0)) {
				throw CustomError(ERROR.INVALID_SNAPSHOT);
			}
			if (order.type === OrderType.STOP_MARKET && !("price" in order)) {
				return OrderFactory.createOrder({
					...order,
					type: OrderType.STOP_MARKET,
					size,
					stopPrice,
				});
			}
			if (
				order.type === OrderType.STOP_LIMIT &&
				"price" in order &&
				"timeInForce" in order &&
				"isOCO" in order
			) {
				const price = parseNumber(order.price);
				if (!price.isGreaterThan(0)) {
					throw CustomError(ERROR.INVALID_SNAPSHOT);
				}
				return OrderFactory.createOrder({
					...order,
					type: OrderType.STOP_LIMIT,
					size,
					price,
					stopPrice,
				});
			}
			throw CustomError(ERROR.INVALID_SNAPSHOT);
		};

		this._lastOp = snapshot.lastOp;
		for (const level of snapshot.bids) {
			for (const order of level.orders) {
				const newOrder = restoreLimitOrder(order);
				this.orders[newOrder.id] = newOrder;
				this.bids.append(newOrder);
			}
		}

		for (const level of snapshot.asks) {
			for (const order of level.orders) {
				const newOrder = restoreLimitOrder(order);
				this.orders[newOrder.id] = newOrder;
				this.asks.append(newOrder);
			}
		}

		if (snapshot.stopBook?.bids?.length > 0) {
			for (const level of snapshot.stopBook.bids) {
				for (const order of level.orders) {
					const newOrder = restoreStopOrder(order);
					this.stopBook.add(newOrder);
				}
			}
		}

		if (snapshot.stopBook?.asks?.length > 0) {
			for (const level of snapshot.stopBook.asks) {
				for (const order of level.orders) {
					const newOrder = restoreStopOrder(order);
					this.stopBook.add(newOrder);
				}
			}
		}
	};

	/**
	 * Remove an existing order with given ID from the order book
	 * @param orderID The id of the order to be deleted
	 * @param internalDeletion Set to true when the delete comes from internal operations
	 * @returns The removed order if exists or `undefined`
	 */
	private readonly _cancelOrder = (
		orderID: string,
		internalDeletion = false,
	): ICancelOrder | undefined => {
		const order = this.orders[orderID];
		if (order === undefined) return;
		delete this.orders[orderID];
		const side = order.side === Side.BUY ? this.bids : this.asks;
		const response: ICancelOrder = {
			order: side.remove(order)?.toObject(),
		};

		// Delete OCO Order only when the delete request comes from user
		if (!internalDeletion && order.ocoStopPrice !== undefined) {
			response.stopOrder = this.stopBook
				.remove(order.side, orderID, order.ocoStopPrice)
				?.toObject();
		}

		if (this.enableJournaling) {
			response.log = {
				opId: internalDeletion ? this._lastOp : ++this._lastOp,
				ts: Date.now(),
				op: "d",
				o: { orderID },
			};
		}
		return response;
	};

	private readonly getProcessOrderResponse = (
		size: BigNumber,
	): IProcessOrder => {
		return {
			done: [],
			activated: [],
			partial: null,
			partialQuantityProcessed: BigNumber(0),
			quantityLeft: size,
			err: null,
		};
	};

	private readonly createLimitOrder = (
		response: IProcessOrder,
		side: Side,
		orderID: string,
		size: BigNumber,
		price: BigNumber,
		postOnly: boolean,
		timeInForce: TimeInForce,
		ocoStopPrice?: BigNumber,
	): LimitOrder | undefined => {
		let quantityToTrade = size;
		let sideToProcess: OrderSide;
		let sideToAdd: OrderSide;
		let comparator: (a: BigNumber, b: BigNumber) => boolean;
		let iter: () => OrderQueue | undefined;
		if (side === Side.BUY) {
			sideToAdd = this.bids;
			sideToProcess = this.asks;
			comparator = this.greaterThanOrEqual;
			iter = this.asks.minPriceQueue;
		} else {
			sideToAdd = this.asks;
			sideToProcess = this.bids;
			comparator = this.lowerThanOrEqual;
			iter = this.bids.maxPriceQueue;
		}

		if (timeInForce === TimeInForce.FOK) {
			const fillable = this.canFillOrder(sideToProcess, side, size, price);
			if (!fillable) {
				response.err = CustomError(ERROR.LIMIT_ORDER_FOK_NOT_FILLABLE);
				return;
			}
		}

		let bestPrice = iter();
		const priceBefore = this._marketPrice;
		while (
			quantityToTrade.isGreaterThan(0) &&
			sideToProcess.len().isGreaterThan(0) &&
			bestPrice !== undefined &&
			comparator(price, bestPrice.price())
		) {
			if (postOnly) {
				response.err = CustomError(ERROR.LIMIT_ORDER_POST_ONLY);
				return;
			}
			const { done, partial, partialQuantityProcessed, quantityLeft } =
				this.processQueue(bestPrice, quantityToTrade);
			response.done = response.done.concat(done);
			response.partial = partial;
			response.partialQuantityProcessed = partialQuantityProcessed;
			quantityToTrade = quantityLeft;
			response.quantityLeft = quantityToTrade;
			bestPrice = iter();
		}

		this.executeConditionalOrder(side, priceBefore, response);

		let order: LimitOrder;
		const takerQty = size.minus(quantityToTrade);
		const makerQty = quantityToTrade;
		if (quantityToTrade.isGreaterThan(0)) {
			order = OrderFactory.createOrder({
				type: OrderType.LIMIT,
				id: orderID,
				side,
				size: quantityToTrade,
				origSize: size,
				price,
				time: Date.now(),
				timeInForce,
				postOnly,
				takerQty,
				makerQty,
				...(ocoStopPrice !== undefined ? { ocoStopPrice } : {}),
			});
			if (response.done.length > 0) {
				response.partialQuantityProcessed = size.minus(quantityToTrade);
				response.partial = order.toObject();
			}
			this.orders[orderID] = sideToAdd.append(order);
		} else {
			let totalQuantity = BigNumber(0);
			let totalPrice = BigNumber(0);

			response.done.forEach((order: IOrder) => {
				totalQuantity = totalQuantity.plus(order.size);
				totalPrice = totalPrice.plus(
					(order as ILimitOrder).price.multipliedBy(order.size),
				);
			});

			if (
				response.partialQuantityProcessed.isGreaterThan(0) &&
				response.partial !== null
			) {
				totalQuantity = totalQuantity.plus(response.partialQuantityProcessed);
				totalPrice = totalPrice.plus(
					response.partial.price.multipliedBy(
						response.partialQuantityProcessed,
					),
				);
			}
			order = OrderFactory.createOrder({
				id: orderID,
				type: OrderType.LIMIT,
				side,
				size,
				origSize: size,
				price: totalPrice.dividedBy(totalQuantity),
				time: Date.now(),
				timeInForce,
				postOnly,
				takerQty,
				makerQty,
			});
			response.done.push(order.toObject());
		}

		// If IOC order was not matched completely remove from the order book
		if (
			timeInForce === TimeInForce.IOC &&
			response.quantityLeft.isGreaterThan(0)
		) {
			this._cancelOrder(orderID, true);
		}
		return order;
	};

	private readonly executeConditionalOrder = (
		side: Side,
		priceBefore: BigNumber,
		response: IProcessOrder,
	): void => {
		if (!this.experimentalConditionalOrders) return;
		const pendingOrders = this.stopBook.getConditionalOrders(
			side,
			priceBefore,
			this._marketPrice,
		);
		if (pendingOrders.length > 0) {
			const toBeExecuted: StopOrder[] = [];
			// Before get all orders to be executed and clean up the stop queue
			// in order to avoid that an executed limit/market order run against
			// the same stop order queue
			pendingOrders.forEach((queue) => {
				while (queue.len() > 0) {
					const headOrder = queue.removeFromHead();
					if (headOrder !== undefined) toBeExecuted.push(headOrder);
				}
				// Queue is empty now so remove the priceLevel
				this.stopBook.removePriceLevel(side, queue.price);
			});
			toBeExecuted.forEach((stopOrder) => {
				if (stopOrder.type === OrderType.STOP_MARKET) {
					this._market(
						{
							id: stopOrder.id,
							side: stopOrder.side,
							size: stopOrder.size,
						},
						response,
					);
				} else {
					if (stopOrder.isOCO) {
						this._cancelOrder(stopOrder.id, true);
					}
					this._limit(
						{
							id: stopOrder.id,
							side: stopOrder.side,
							size: stopOrder.size,
							price: stopOrder.price,
							timeInForce: stopOrder.timeInForce,
						},
						response,
					);
				}
				response.activated.push(stopOrder.toObject());
			});
		}
	};

	private readonly replayJournal = (journal: JournalLog[]): void => {
		for (const log of journal) {
			switch (log.op) {
				case "m": {
					const { side, size } = log.o;
					if (side == null || size == null) {
						throw CustomError(ERROR.INVALID_JOURNAL_LOG);
					}
					this.market(log.o);
					break;
				}
				case "l": {
					const { side, id, size, price } = log.o;
					if (side == null || id == null || size == null || price == null) {
						throw CustomError(ERROR.INVALID_JOURNAL_LOG);
					}
					this.limit(log.o);
					break;
				}
				case "sm": {
					const { side, size, stopPrice } = log.o;
					if (side == null || size == null || stopPrice == null) {
						throw CustomError(ERROR.INVALID_JOURNAL_LOG);
					}
					this.stopMarket(log.o);
					break;
				}
				case "sl": {
					const { side, id, size, price, stopPrice } = log.o;
					if (
						side == null ||
						id == null ||
						size == null ||
						price == null ||
						stopPrice == null
					) {
						throw CustomError(ERROR.INVALID_JOURNAL_LOG);
					}
					this.stopLimit(log.o);
					break;
				}
				case "oco": {
					const { side, id, size, price, stopPrice, stopLimitPrice } = log.o;
					if (
						side == null ||
						id == null ||
						size == null ||
						price == null ||
						stopPrice == null ||
						stopLimitPrice == null
					) {
						throw CustomError(ERROR.INVALID_JOURNAL_LOG);
					}
					this.oco(log.o);
					break;
				}
				case "d":
					if (log.o.orderID == null)
						throw CustomError(ERROR.INVALID_JOURNAL_LOG);
					this.cancel(log.o.orderID);
					break;
				case "u":
					if (log.o.orderID == null || log.o.orderUpdate == null) {
						throw CustomError(ERROR.INVALID_JOURNAL_LOG);
					}
					this.modify(log.o.orderID, log.o.orderUpdate);
					break;
				default:
					throw CustomError(ERROR.INVALID_JOURNAL_LOG);
			}
		}
	};

	/**
	 * OCO Order:
	 *    Buy: price < marketPrice < stopPrice
	 *    Sell: price > marketPrice > stopPrice
	 */
	private readonly validateOCOOrder = (options: OCOOrderOptions): boolean => {
		let response = false;
		if (
			options.side === Side.BUY &&
			options.price.isLessThan(this._marketPrice) &&
			this._marketPrice.isLessThan(options.stopPrice)
		) {
			response = true;
		}
		if (
			options.side === Side.SELL &&
			options.price.isGreaterThan(this._marketPrice) &&
			this._marketPrice.isGreaterThan(options.stopPrice)
		) {
			response = true;
		}
		return response;
	};

	private readonly greaterThanOrEqual = (
		a: BigNumber,
		b: BigNumber,
	): boolean => {
		return a.isGreaterThanOrEqualTo(b);
	};

	private readonly lowerThanOrEqual = (a: BigNumber, b: BigNumber): boolean => {
		return a.isLessThanOrEqualTo(b);
	};

	private readonly validPositiveNumber = (value: unknown): value is BigNumber =>
		BigNumber.isBigNumber(value) && value.isFinite() && value.isGreaterThan(0);

	private readonly processQueue = (
		orderQueue: OrderQueue,
		quantityToTrade: BigNumber,
	): IProcessOrder => {
		const response: IProcessOrder = {
			done: [],
			activated: [],
			partial: null,
			partialQuantityProcessed: BigNumber(0),
			quantityLeft: quantityToTrade,
			err: null,
		};
		if (response.quantityLeft.isGreaterThan(0)) {
			while (orderQueue.len() > 0 && response.quantityLeft.isGreaterThan(0)) {
				const headOrder = orderQueue.head();
				if (headOrder !== undefined) {
					if (response.quantityLeft.isLessThan(headOrder.size)) {
						const partial = OrderFactory.createOrder({
							...headOrder.toObject(),
							size: headOrder.size.minus(response.quantityLeft),
						});
						response.partial = partial.toObject();
						this.orders[headOrder.id] = partial;
						response.partialQuantityProcessed = response.quantityLeft;
						orderQueue.update(headOrder, partial);
						response.quantityLeft = BigNumber(0);
					} else {
						response.quantityLeft = response.quantityLeft.minus(headOrder.size);
						const canceledOrder = this._cancelOrder(headOrder.id, true);
						/* node:coverage ignore next - Unable to test when order is undefined */
						if (canceledOrder?.order !== undefined) {
							response.done.push(canceledOrder.order);
						}
					}
					// Remove linked OCO Stop Order if any
					if (
						this.experimentalConditionalOrders &&
						headOrder.ocoStopPrice !== undefined
					) {
						this.stopBook.remove(
							headOrder.side,
							headOrder.id,
							headOrder.ocoStopPrice,
						);
					}
					this._marketPrice = headOrder.price;
				}
			}
		}
		return response;
	};

	private readonly canFillOrder = (
		orderSide: OrderSide,
		side: Side,
		size: BigNumber,
		price: BigNumber,
	): boolean => {
		return side === Side.BUY
			? this.buyOrderCanBeFilled(orderSide, size, price)
			: this.sellOrderCanBeFilled(orderSide, size, price);
	};

	private readonly buyOrderCanBeFilled = (
		orderSide: OrderSide,
		size: BigNumber,
		price: BigNumber,
	): boolean => {
		if (orderSide.volume().isLessThan(size)) {
			return false;
		}

		let cumulativeSize = BigNumber(0);
		orderSide.priceTree().forEach((_: BigNumber, level: OrderQueue) => {
			if (
				price.isGreaterThanOrEqualTo(level.price()) &&
				cumulativeSize.isLessThan(size)
			) {
				cumulativeSize = cumulativeSize.plus(level.volume());
			} else {
				return true; // break the loop
			}

			return;
		});
		return cumulativeSize.isGreaterThanOrEqualTo(size);
	};

	private readonly sellOrderCanBeFilled = (
		orderSide: OrderSide,
		size: BigNumber,
		price: BigNumber,
	): boolean => {
		if (orderSide.volume().isLessThan(size)) {
			return false;
		}

		let cumulativeSize = BigNumber(0);
		orderSide.priceTree().forEach((_: BigNumber, level: OrderQueue) => {
			if (
				price.isLessThanOrEqualTo(level.price()) &&
				cumulativeSize.isLessThan(size)
			) {
				cumulativeSize = cumulativeSize.plus(level.volume());
			} else {
				return true; // break the loop
			}

			return;
		});
		return cumulativeSize.isGreaterThanOrEqualTo(size);
	};

	private readonly validateMarketOrder = (
		order: MarketOrderOptions | StopMarketOrderOptions,
	): IProcessOrder => {
		const response = this.getProcessOrderResponse(order.size);

		if (![Side.SELL, Side.BUY].includes(order.side)) {
			response.err = CustomError(ERROR.INVALID_SIDE);
			return response;
		}

		if (!this.validPositiveNumber(order.size)) {
			response.err = CustomError(ERROR.INSUFFICIENT_QUANTITY);
			return response;
		}
		return response;
	};

	private readonly validateLimitOrder = (
		options: LimitOrderOptions | StopLimitOrderOptions,
	): IProcessOrder => {
		const response = this.getProcessOrderResponse(options.size);

		if (![Side.SELL, Side.BUY].includes(options.side)) {
			response.err = CustomError(ERROR.INVALID_SIDE);
			return response;
		}

		if (this.orders[options.id] !== undefined) {
			response.err = CustomError(ERROR.ORDER_ALREDY_EXISTS);
			return response;
		}

		if (
			options.postOnly !== undefined &&
			typeof options.postOnly !== "boolean"
		) {
			response.err = CustomError(ERROR.INVALID_POST_ONLY);
			return response;
		}

		if (!this.validPositiveNumber(options.size)) {
			response.err = CustomError(ERROR.INVALID_QUANTITY);
			return response;
		}

		if (!this.validPositiveNumber(options.price)) {
			response.err = CustomError(ERROR.INVALID_PRICE);
			return response;
		}

		if (
			options.timeInForce &&
			!validTimeInForce.includes(options.timeInForce)
		) {
			response.err = CustomError(ERROR.INVALID_TIF);
			return response;
		}
		return response;
	};
	/* node:coverage ignore next - Don't know why first and last line of each file count as uncovered */
}
