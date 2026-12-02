import assert from "node:assert/strict";
import test from "node:test";
import BigNumber from "bignumber.js";
import { ERROR, ErrorCodes, ErrorMessages } from "../src/errors";
import type { LimitOrder } from "../src/order";
import { OrderBook } from "../src/orderbook";
import type { OrderQueue } from "../src/orderqueue";
import type { StopQueue } from "../src/stopqueue";
import {
	type ILimitOrder,
	type IProcessOrder,
	type IStopLimitOrder,
	type IStopMarketOrder,
	type JournalLog,
	type LegacySnapshot,
	OrderType,
	type SerializedSnapshot,
	Side,
	type Snapshot,
	type StopOrder,
	TimeInForce,
} from "../src/types";

const addDepth = (
	ob: OrderBook,
	prefix: string,
	quantity: number,
	journal?: JournalLog[],
): void => {
	for (let index = 50; index < 100; index += 10) {
		const response = ob.limit({
			side: Side.BUY,
			id: `${prefix}buy-${index}`,
			size: BigNumber(quantity),
			price: BigNumber(index),
		});
		if (journal != null && response.log != null) journal.push(response.log);
	}
	for (let index = 100; index < 150; index += 10) {
		const response = ob.limit({
			side: Side.SELL,
			id: `${prefix}sell-${index}`,
			size: BigNumber(quantity),
			price: BigNumber(index),
		});
		if (journal != null && response.log != null) journal.push(response.log);
	}
};

const assertInvalidSnapshot = (restore: () => OrderBook): void => {
	try {
		restore();
		assert.fail("expected invalid snapshot to throw");
	} catch (error) {
		assert.equal(error?.message, ErrorMessages.INVALID_SNAPSHOT);
		assert.equal(error?.code, ErrorCodes.INVALID_SNAPSHOT);
	}
};

// First test the addDepth function used by all the other test
void test("test addDepth testing function", () => {
	const ob = new OrderBook();
	addDepth(ob, "", 10);
	assert.equal(
		ob.toString(),
		"\n140 -> 10\n130 -> 10\n120 -> 10\n110 -> 10\n100 -> 10\r\n------------------------------------\n90 -> 10\n80 -> 10\n70 -> 10\n60 -> 10\n50 -> 10",
	);
});
void test("test limit place", () => {
	const ob = new OrderBook();
	const size = 2;
	for (let index = 50; index < 100; index += 10) {
		const { done, partial, partialQuantityProcessed, err } = ob.limit({
			side: Side.BUY,
			id: `buy-${index}`,
			size: BigNumber(size),
			price: BigNumber(index),
		});
		assert.equal(done.length, 0);
		assert.equal(partial === null, true);
		assert.equal(partialQuantityProcessed.toNumber(), 0);
		assert.equal(err === null, true);
	}

	for (let index = 100; index < 150; index += 10) {
		const { done, partial, partialQuantityProcessed, err } = ob.limit({
			side: Side.SELL,
			id: `sell-${index}`,
			size: BigNumber(size),
			price: BigNumber(index),
		});
		assert.equal(done.length, 0);
		assert.equal(partial === null, true);
		assert.equal(partialQuantityProcessed.toNumber(), 0);
		assert.equal(err === null, true);
	}

	assert.equal(ob.order("fake") === undefined, true);
	const orderSell100 = ob.order("sell-100");
	assert.equal(orderSell100?.side, Side.SELL);
	assert.equal(orderSell100?.size.toNumber(), size);
	assert.equal(orderSell100?.price.toNumber(), 100);

	const depth = ob.depth();

	depth.forEach((side, index) => {
		side.forEach((level, subIndex) => {
			assert.equal(level[1].toNumber(), 2);
			const price = index === 0 ? 100 + 10 * subIndex : 90 - 10 * subIndex;
			assert.equal(level[0].toNumber(), price);
		});
	});
});

void test("test limit", () => {
	const ob = new OrderBook();

	addDepth(ob, "", 2);
	assert.equal(ob.marketPrice.toNumber(), 0);
	const process1 =
		// { done, partial, partialQuantityProcessed, quantityLeft, err }
		ob.limit({
			side: Side.BUY,
			id: "order-b100",
			size: BigNumber(1),
			price: BigNumber(100),
		});

	assert.equal(ob.marketPrice.toNumber(), 100);
	assert.equal(process1.err === null, true);
	assert.equal(process1.done[0].id, "order-b100");
	assert.equal((process1.done[0] as ILimitOrder).makerQty.toNumber(), 0);
	assert.equal((process1.done[0] as ILimitOrder).takerQty.toNumber(), 1);
	assert.equal(
		(process1.done[0] as ILimitOrder).makerQty
			.plus((process1.done[0] as ILimitOrder).takerQty)
			.toNumber(),
		(process1.done[0] as ILimitOrder).origSize.toNumber(),
	);

	assert.equal(process1.partial?.id, "sell-100");
	assert.equal(process1.partial?.origSize.toNumber(), 2);
	assert.equal(process1.partial?.size.toNumber(), 1);
	assert.equal(process1.partial?.takerQty.toNumber(), 0);
	assert.equal(process1.partial?.makerQty.toNumber(), 2);
	assert.equal(process1.partialQuantityProcessed.toNumber(), 1);
	assert.equal(process1.quantityLeft.toNumber(), 0);
	assert.equal(
		process1.partialQuantityProcessed.plus(process1.quantityLeft).toNumber(),
		(process1.done[0] as ILimitOrder).origSize.toNumber(),
	);

	const process2 =
		// { done, partial, partialQuantityProcessed, quantityLeft, err } =
		ob.limit({
			side: Side.BUY,
			id: "order-b150",
			size: BigNumber(10),
			price: BigNumber(150),
		});
	assert.equal(process2.err === null, true);
	assert.equal(process2.done.length, 5);
	assert.equal(process2.partial?.id, "order-b150");
	assert.equal(process2.partial?.origSize.toNumber(), 10);
	assert.equal(process2.partial?.size.toNumber(), 1);
	assert.equal(process2.partial?.takerQty.toNumber(), 9);
	assert.equal(process2.partial?.makerQty.toNumber(), 1);
	assert.equal(
		process2.partial?.takerQty.plus(process2.partial?.makerQty).toNumber(),
		process2.partial?.origSize.toNumber(),
	);
	assert.equal(process2.partialQuantityProcessed.toNumber(), 9);
	assert.equal(process2.quantityLeft.toNumber(), 1);
	assert.equal(
		process2.partialQuantityProcessed.plus(process2.quantityLeft).toNumber(),
		process2.partial?.origSize.toNumber(),
	);

	const process3 = ob.limit({
		side: Side.SELL,
		id: "buy-70",
		size: BigNumber(11),
		price: BigNumber(40),
	});
	assert.equal(process3.err?.message, ErrorMessages.ORDER_ALREDY_EXISTS);
	assert.equal(process3.err?.code, ErrorCodes.ORDER_ALREDY_EXISTS);

	const process4 = ob.limit({
		side: Side.SELL,
		id: "fake-70",
		size: BigNumber(0),
		price: BigNumber(40),
	});
	assert.equal(process4.err?.message, ErrorMessages.INVALID_QUANTITY);
	assert.equal(process4.err?.code, ErrorCodes.INVALID_QUANTITY);

	const process5 = ob.limit({
		// @ts-expect-error invalid side
		side: "unsupported-side",
		id: "order-70",
		size: BigNumber(70),
		price: BigNumber(100),
	});
	assert.equal(process5.err?.message, ErrorMessages.INVALID_SIDE);
	assert.equal(process5.err?.code, ErrorCodes.INVALID_SIDE);

	const removed = ob.cancel("order-b100");
	assert.equal(removed === undefined, true);
	// Test also the createOrder method
	const process6 = ob.createOrder({
		type: OrderType.LIMIT,
		side: Side.SELL,
		size: BigNumber(11),
		price: BigNumber(40),
		id: "order-s40",
		timeInForce: TimeInForce.GTC,
	});
	assert.equal(ob.marketPrice.toNumber(), 50);
	assert.equal(process6.err === null, true);
	assert.equal(process6.done.length, 7);
	assert.equal(process6.partial === null, true);
	assert.equal(process6.partialQuantityProcessed.toNumber(), 0);

	const process7 = ob.limit({
		side: Side.SELL,
		id: "fake-wrong-size",
		// @ts-expect-error size must be a number
		size: "0",
		price: BigNumber(40),
	});
	assert.equal(process7.err?.message, ErrorMessages.INVALID_QUANTITY);
	assert.equal(process7.err?.code, ErrorCodes.INVALID_QUANTITY);

	const process8 = ob.limit({
		side: Side.SELL,
		id: "fake-wrong-size",
		// @ts-expect-error size must be a number
		size: null,
		price: BigNumber(40),
	});
	assert.equal(process8.err?.message, ErrorMessages.INVALID_QUANTITY);
	assert.equal(process8.err?.code, ErrorCodes.INVALID_QUANTITY);

	const process9 = ob.limit({
		side: Side.SELL,
		id: "fake-wrong-price",
		size: BigNumber(10),
		// @ts-expect-error price must be a number
		price: "40",
	});
	assert.equal(process9.err?.message, ErrorMessages.INVALID_PRICE);
	assert.equal(process9.err?.code, ErrorCodes.INVALID_PRICE);

	// @ts-expect-error missing price
	const process10 = ob.limit({
		side: Side.SELL,
		id: "fake-without-price",
		size: BigNumber(10),
	});
	assert.equal(process10.err?.message, ErrorMessages.INVALID_PRICE);
	assert.equal(process10.err?.code, ErrorCodes.INVALID_PRICE);

	const process11 = ob.limit({
		side: Side.SELL,
		id: "unsupported-tif",
		size: BigNumber(10),
		price: BigNumber(10),
		// @ts-expect-error invalid time in force
		timeInForce: "FAKE",
	});
	assert.equal(process11.err?.message, ErrorMessages.INVALID_TIF);
	assert.equal(process11.err?.code, ErrorCodes.INVALID_TIF);
});

void test("test limit with postOnly", () => {
	const ob = new OrderBook();

	addDepth(ob, "", 2);
	assert.equal(ob.marketPrice.toNumber(), 0);
	const process1 = ob.limit({
		side: Side.BUY,
		id: "order-b90",
		size: BigNumber(2),
		price: BigNumber(90),
		postOnly: true,
	});
	assert.equal(process1.err, null);
	assert.equal(process1.quantityLeft.toNumber(), 2);

	const process2 = ob.limit({
		side: Side.BUY,
		id: "order-b100",
		size: BigNumber(3),
		price: BigNumber(100),
		postOnly: true,
	});
	assert.equal(process2.err?.message, ErrorMessages.LIMIT_ORDER_POST_ONLY);
	assert.equal(process2.err?.code, ErrorCodes.LIMIT_ORDER_POST_ONLY);

	assert.equal(process2.quantityLeft.toNumber(), 3);
});

void test("test limit FOK and IOC", () => {
	const ob = new OrderBook();
	addDepth(ob, "", 2);
	const process1 = ob.limit({
		side: Side.BUY,
		id: "order-fok-b100",
		size: BigNumber(3),
		price: BigNumber(100),
		timeInForce: TimeInForce.FOK,
	});
	assert.equal(
		process1.err?.message,
		ErrorMessages.LIMIT_ORDER_FOK_NOT_FILLABLE,
	);
	assert.equal(process1.err?.code, ErrorCodes.LIMIT_ORDER_FOK_NOT_FILLABLE);

	const process2 = ob.limit({
		side: Side.SELL,
		id: "order-fok-s90",
		size: BigNumber(3),
		price: BigNumber(90),
		timeInForce: TimeInForce.FOK,
	});
	assert.equal(
		process2.err?.message,
		ErrorMessages.LIMIT_ORDER_FOK_NOT_FILLABLE,
	);
	assert.equal(process2.err?.code, ErrorCodes.LIMIT_ORDER_FOK_NOT_FILLABLE);

	const process3 = ob.limit({
		side: Side.BUY,
		id: "buy-order-size-greather-than-order-side-volume",
		size: BigNumber(30),
		price: BigNumber(100),
		timeInForce: TimeInForce.FOK,
	});
	assert.equal(
		process3.err?.message,
		ErrorMessages.LIMIT_ORDER_FOK_NOT_FILLABLE,
	);
	assert.equal(process3.err?.code, ErrorCodes.LIMIT_ORDER_FOK_NOT_FILLABLE);

	const process4 = ob.limit({
		side: Side.SELL,
		id: "sell-order-size-greather-than-order-side-volume",
		size: BigNumber(30),
		price: BigNumber(90),
		timeInForce: TimeInForce.FOK,
	});
	assert.equal(
		process4.err?.message,
		ErrorMessages.LIMIT_ORDER_FOK_NOT_FILLABLE,
	);
	assert.equal(process4.err?.code, ErrorCodes.LIMIT_ORDER_FOK_NOT_FILLABLE);

	ob.limit({
		side: Side.BUY,
		id: "order-ioc-b100",
		size: BigNumber(3),
		price: BigNumber(100),
		timeInForce: TimeInForce.IOC,
	});
	assert.equal(ob.order("order-ioc-b100") === undefined, true);

	const processIOC = ob.limit({
		side: Side.SELL,
		id: "order-ioc-s90",
		size: BigNumber(3),
		price: BigNumber(90),
		timeInForce: TimeInForce.IOC,
	});
	assert.equal(ob.order("order-ioc-s90") === undefined, true);
	assert.equal(processIOC.partial?.id, "order-ioc-s90");

	const processFOKBuy = ob.limit({
		side: Side.BUY,
		id: "order-fok-b110",
		size: BigNumber(2),
		price: BigNumber(120),
		timeInForce: TimeInForce.FOK,
	});

	assert.equal(processFOKBuy.err === null, true);
	assert.equal(processFOKBuy.quantityLeft.toNumber(), 0);

	const processFOKSell = ob.limit({
		side: Side.SELL,
		id: "order-fok-sell-4-70",
		size: BigNumber(4),
		price: BigNumber(70),
		timeInForce: TimeInForce.FOK,
	});
	assert.equal(processFOKSell.err === null, true);
	assert.equal(processFOKSell.quantityLeft.toNumber(), 0);
});

void test("test market", () => {
	const ob = new OrderBook();

	addDepth(ob, "", 2);

	const process1 =
		// { done, partial, partialQuantityProcessed, quantityLeft, err }
		ob.market({ side: Side.BUY, size: BigNumber(3) });

	assert.equal(process1.err === null, true);
	assert.equal(process1.quantityLeft.toNumber(), 0);
	assert.equal(process1.partialQuantityProcessed.toNumber(), 1);

	// Test also the createOrder method
	const process3 =
		// { done, partial, partialQuantityProcessed, quantityLeft, err } =
		ob.createOrder({
			type: OrderType.MARKET,
			side: Side.SELL,
			size: BigNumber(12),
		});

	assert.equal(process3.done.length, 5);
	assert.equal(process3.err === null, true);
	assert.equal(process3.partial === null, true);
	assert.equal(process3.partialQuantityProcessed.toNumber(), 0);
	assert.equal(process3.quantityLeft.toNumber(), 2);

	// @ts-expect-error size must be a BigNumber
	const process4 = ob.market({ side: Side.SELL, size: "0" });
	assert.equal(process4.err?.message, ErrorMessages.INSUFFICIENT_QUANTITY);
	assert.equal(process4.err?.code, ErrorCodes.INSUFFICIENT_QUANTITY);

	// @ts-expect-error missing size
	const process5 = ob.market({ side: Side.SELL });
	assert.equal(process5.err?.message, ErrorMessages.INSUFFICIENT_QUANTITY);
	assert.equal(process5.err?.code, ErrorCodes.INSUFFICIENT_QUANTITY);

	// @ts-expect-error invalid side
	const process6 = ob.market({ side: "unsupported-side", size: 100 });
	assert.equal(process6.err?.message, ErrorMessages.INVALID_SIDE);
	assert.equal(process6.err?.code, ErrorCodes.INVALID_SIDE);
});

void test("createOrder error", () => {
	const ob = new OrderBook();
	addDepth(ob, "", 2);
	const result = ob.createOrder({
		// @ts-expect-error invalid order type
		type: "wrong-market-type",
		side: Side.SELL,
		size: BigNumber(10),
	});
	assert.equal(result.err?.message, ErrorMessages.INVALID_ORDER_TYPE);
	assert.equal(result.err?.code, ErrorCodes.INVALID_ORDER_TYPE);

	// Added for testing with default timeOnForce when not provided
	const process1 = ob.createOrder({
		type: OrderType.LIMIT,
		id: "buy-1-at-90",
		side: Side.BUY,
		size: BigNumber(1),
		price: BigNumber(90),
	});
	assert.equal(process1.done.length, 0);
	assert.equal(process1.partial, null);
	assert.equal(process1.partialQuantityProcessed.toNumber(), 0);
	assert.equal(process1.quantityLeft.toNumber(), 1);
	assert.equal(process1.err, null);
});

/**
 * Stop-Market Order:
 *    Buy: marketPrice < stopPrice
 *    Sell: marketPrice > stopPrice
 */
void test("test stop_market order", () => {
	const ob = new OrderBook({ experimentalConditionalOrders: true });

	addDepth(ob, "", 2);
	// We need to create at least on maket order in order to set
	// the market price
	ob.market({ side: Side.BUY, size: BigNumber(3) });
	assert.equal(ob.marketPrice.toNumber(), 110);

	{
		// Test stop market BUY wrong stopPrice
		const wrongStopPrice = ob.stopMarket({
			side: Side.BUY,
			size: BigNumber(1),
			stopPrice: ob.marketPrice.minus(10),
		}); // Below market price
		assert.equal(
			wrongStopPrice.err?.message,
			ErrorMessages.INVALID_CONDITIONAL_ORDER,
		);
		assert.equal(
			wrongStopPrice.err?.code,
			ErrorCodes.INVALID_CONDITIONAL_ORDER,
		);
		const wrongStopPrice2 = ob.stopMarket({
			side: Side.BUY,
			size: BigNumber(1),
			stopPrice: ob.marketPrice,
		}); // Same as market price
		assert.equal(
			wrongStopPrice2.err?.message,
			ErrorMessages.INVALID_CONDITIONAL_ORDER,
		);
		assert.equal(
			wrongStopPrice2.err?.code,
			ErrorCodes.INVALID_CONDITIONAL_ORDER,
		);
		const wrongOtherOrderOption1 = ob.stopMarket({
			// @ts-expect-error invalid side
			side: "wrong-side",
			size: BigNumber(1),
		});
		assert.equal(wrongOtherOrderOption1.err != null, true);

		// @ts-expect-error size must be greather than 0
		const wrongOtherOrderOption2 = ob.stopMarket({ side: Side.BUY, size: 0 });
		assert.equal(wrongOtherOrderOption2.err != null, true);

		// Add a stop market BUY order
		const beforeMarketPrice = ob.marketPrice;
		const stopPrice = BigNumber(120);
		const size = BigNumber(1);
		const stopMarketBuy = ob.stopMarket({ side: Side.BUY, size, stopPrice });

		// Market price should be the same as before
		assert.equal(ob.marketPrice, beforeMarketPrice);
		const stopOrder = stopMarketBuy.done[0];
		assert.equal(stopOrder.type, OrderType.STOP_MARKET);
		assert.equal(stopOrder.side, Side.BUY);
		assert.equal(stopOrder.size.toNumber(), size.toNumber());
		assert.equal(stopOrder.stopPrice.toNumber(), stopPrice.toNumber());
		assert.equal(stopMarketBuy.quantityLeft, size);
		assert.equal(stopMarketBuy.err, null);

		// Create a market order that activate the stop order
		const resp = ob.market({ side: Side.BUY, size: BigNumber(2) });
		const activatedStopOrder = resp.activated[0];
		assert.equal(JSON.stringify(activatedStopOrder), JSON.stringify(stopOrder));
		assert.equal(resp.done.length, 2);
		assert.equal(resp.partial, null);
		assert.equal(resp.err, null);
	}

	{
		// Add a stop market SELL order
		// Test stop market BUY wrong stopPrice
		const wrongStopPrice = ob.stopMarket({
			side: Side.SELL,
			size: BigNumber(1),
			stopPrice: ob.marketPrice.plus(10),
		}); // Above market price
		assert.equal(
			wrongStopPrice.err?.message,
			ErrorMessages.INVALID_CONDITIONAL_ORDER,
		);
		assert.equal(
			wrongStopPrice.err?.code,
			ErrorCodes.INVALID_CONDITIONAL_ORDER,
		);
		const wrongStopPrice2 = ob.stopMarket({
			side: Side.SELL,
			size: BigNumber(1),
			stopPrice: ob.marketPrice,
		}); // Same as market price
		assert.equal(
			wrongStopPrice2.err?.message,
			ErrorMessages.INVALID_CONDITIONAL_ORDER,
		);
		assert.equal(
			wrongStopPrice2.err?.code,
			ErrorCodes.INVALID_CONDITIONAL_ORDER,
		);

		// Add a stop market SELL order
		const beforeMarketPrice = ob.marketPrice;
		const stopPrice = BigNumber(100);
		const size = BigNumber(2);
		const stopMarketSell = ob.stopMarket({
			side: Side.SELL,
			size,
			stopPrice,
		});

		// Market price should be the same as before
		assert.equal(ob.marketPrice, beforeMarketPrice);
		const stopOrder = stopMarketSell.done[0] as IStopMarketOrder;
		assert.equal(stopOrder.type, OrderType.STOP_MARKET);
		assert.equal(stopOrder.side, Side.SELL);
		assert.equal(stopOrder.size.toNumber(), size.toNumber());
		assert.equal(stopOrder.stopPrice.toNumber(), stopPrice.toNumber());
		assert.equal(stopMarketSell.quantityLeft, size);
		assert.equal(stopMarketSell.err, null);

		// Create a market order that activate the stop order
		const resp = ob.market({ side: Side.SELL, size: BigNumber(2) });
		const activatedStopOrder = resp.activated[0];
		assert.equal(JSON.stringify(activatedStopOrder), JSON.stringify(stopOrder));
		assert.equal(resp.done.length, 2);
		assert.equal(resp.partial, null);
		assert.equal(resp.err, null);
	}

	{
		// Use the createOrder method to create a stop order
		const size = BigNumber(2);
		const stopPrice = ob.marketPrice.minus(10);
		const response = ob.createOrder({
			type: OrderType.STOP_MARKET,
			side: Side.SELL,
			size,
			stopPrice,
		});
		const stopOrder = response.done[0];
		assert.equal(stopOrder.type, OrderType.STOP_MARKET);
		assert.equal(stopOrder.side, Side.SELL);
		assert.equal(stopOrder.size.toNumber(), size.toNumber());
		assert.equal(stopOrder.stopPrice.toNumber(), stopPrice.toNumber());
		assert.equal(response.err, null);
		assert.equal(response.quantityLeft.toNumber(), 2);
	}
});

/**
 * Stop-Limit Order:
 *    Buy: marketPrice < stopPrice <= price
 *    Sell: marketPrice > stopPrice >= price
 */
void test("test stop_limit order", () => {
	const ob = new OrderBook({ experimentalConditionalOrders: true });

	addDepth(ob, "", 2);
	// We need to create at least on maket order in order to set
	// the market price
	ob.market({ side: Side.BUY, size: BigNumber(3) });
	assert.equal(ob.marketPrice.toNumber(), 110);

	{
		// Test stop limit BUY wrong stopPrice
		const wrongStopPrice = ob.stopLimit({
			id: "fake-id",
			side: Side.BUY,
			size: BigNumber(1),
			stopPrice: ob.marketPrice.minus(10), // Below market price
			price: ob.marketPrice,
		});
		assert.equal(
			wrongStopPrice.err?.message,
			ErrorMessages.INVALID_CONDITIONAL_ORDER,
		);
		assert.equal(
			wrongStopPrice.err?.code,
			ErrorCodes.INVALID_CONDITIONAL_ORDER,
		);
		const wrongStopPrice2 = ob.stopLimit({
			id: "fake-id",
			side: Side.BUY,
			size: BigNumber(1),
			stopPrice: ob.marketPrice,
			price: ob.marketPrice,
		}); // Same as market price
		assert.equal(
			wrongStopPrice2.err?.message,
			ErrorMessages.INVALID_CONDITIONAL_ORDER,
		);
		assert.equal(
			wrongStopPrice2.err?.code,
			ErrorCodes.INVALID_CONDITIONAL_ORDER,
		);
		const wrongOtherOrderOption1 = ob.stopLimit({
			// @ts-expect-error invalid side
			side: "wrong-side",
			size: BigNumber(1),
			price: BigNumber(10),
		});
		assert.equal(wrongOtherOrderOption1.err != null, true);

		// @ts-expect-error size must be greather than 0
		const wrongOtherOrderOption2 = ob.stopLimit({
			side: Side.BUY,
			size: BigNumber(0),
			price: BigNumber(10),
		});
		assert.equal(wrongOtherOrderOption2.err != null, true);

		// @ts-expect-error price must be greather than 0
		const wrongOtherOrderOption3 = ob.stopLimit({
			side: Side.BUY,
			size: BigNumber(1),
			price: BigNumber(0),
		});
		assert.equal(wrongOtherOrderOption3.err != null, true);

		// Add a stop limit BUY order
		const beforeMarketPrice = ob.marketPrice;
		const stopPrice = BigNumber(120);
		const price = BigNumber(130);
		const size = BigNumber(1);
		const stopLimitBuy = ob.stopLimit({
			id: "stop-limit-buy-1",
			side: Side.BUY,
			size,
			stopPrice,
			price,
			timeInForce: TimeInForce.IOC,
		});

		// Market price should be the same as before
		assert.equal(ob.marketPrice, beforeMarketPrice);
		const stopOrder = stopLimitBuy.done[0] as IStopLimitOrder;
		assert.equal(stopOrder.type, OrderType.STOP_LIMIT);
		assert.equal(stopOrder.side, Side.BUY);
		assert.equal(stopOrder.size.toNumber(), size.toNumber());
		assert.equal(stopOrder.price.toNumber(), price.toNumber());
		assert.equal(stopOrder.stopPrice.toNumber(), stopPrice.toNumber());
		assert.equal(stopOrder.timeInForce, TimeInForce.IOC);
		assert.equal(stopLimitBuy.quantityLeft, size);
		assert.equal(stopLimitBuy.err, null);

		// Create a market order that activate the stop order
		const resp = ob.market({ side: Side.BUY, size: BigNumber(6) });
		const activatedStopOrder = resp.activated[0];
		assert.equal(JSON.stringify(activatedStopOrder), JSON.stringify(stopOrder));
		assert.equal(resp.done.length, 3);

		// The stop order becomes a LimitOrder
		const partialOrder = resp.partial as ILimitOrder;
		assert.equal(partialOrder.id, stopOrder.id);
		assert.equal(partialOrder.type, OrderType.LIMIT);
		assert.equal(resp.err, null);
	}

	// addDepth(ob, "second-run-", 2);
	ob.market({ side: Side.SELL, size: BigNumber(1) });

	{
		// Test stop limit SELL wrong stopPrice
		const wrongStopPrice = ob.stopLimit({
			id: "fake-id",
			side: Side.SELL,
			size: BigNumber(1),
			stopPrice: ob.marketPrice.plus(10), // Above market price
			price: ob.marketPrice,
		});
		assert.equal(
			wrongStopPrice.err?.message,
			ErrorMessages.INVALID_CONDITIONAL_ORDER,
		);
		assert.equal(
			wrongStopPrice.err?.code,
			ErrorCodes.INVALID_CONDITIONAL_ORDER,
		);
		const wrongStopPrice2 = ob.stopLimit({
			id: "fake-id",
			side: Side.SELL,
			size: BigNumber(1),
			stopPrice: ob.marketPrice,
			price: ob.marketPrice,
		}); // Same as market price
		assert.equal(
			wrongStopPrice2.err?.message,
			ErrorMessages.INVALID_CONDITIONAL_ORDER,
		);
		assert.equal(
			wrongStopPrice2.err?.code,
			ErrorCodes.INVALID_CONDITIONAL_ORDER,
		);

		// Add a stop limit BUY order
		const beforeMarketPrice = ob.marketPrice;
		const stopPrice = BigNumber(80);
		const price = BigNumber(70);
		const size = BigNumber(1);
		const stopLimitSell = ob.stopLimit({
			id: "stop-limit-sell-1",
			side: Side.SELL,
			size,
			stopPrice,
			price,
		});

		// Market price should be the same as before
		assert.equal(ob.marketPrice, beforeMarketPrice);
		const stopOrder = stopLimitSell.done[0] as IStopLimitOrder;
		assert.equal(stopOrder.type, OrderType.STOP_LIMIT);
		assert.equal(stopOrder.side, Side.SELL);
		assert.equal(stopOrder.size.toNumber(), size.toNumber());
		assert.equal(stopOrder.price.toNumber(), price.toNumber());
		assert.equal(stopOrder.stopPrice.toNumber(), stopPrice.toNumber());
		assert.equal(stopOrder.timeInForce, TimeInForce.GTC);
		assert.equal(stopLimitSell.quantityLeft.toNumber(), size.toNumber());
		assert.equal(stopLimitSell.err, null);

		// Create a market order that activate the stop order
		const resp = ob.market({ side: Side.SELL, size: BigNumber(6) });
		const activatedStopOrder = resp.activated[0];
		assert.equal(JSON.stringify(activatedStopOrder), JSON.stringify(stopOrder));
		assert.equal(resp.done.length, 3);

		// The stop order becomes a LimitOrder
		const partialOrder = resp.partial as ILimitOrder;
		assert.equal(partialOrder.id, stopOrder.id);
		assert.equal(partialOrder.type, OrderType.LIMIT);
		assert.equal(resp.err, null);
	}

	{
		// Use the createOrder method to create a stop order
		const size = BigNumber(2);
		const stopPrice = ob.marketPrice.minus(10);
		const price = ob.marketPrice.minus(10);
		const response = ob.createOrder({
			type: OrderType.STOP_LIMIT,
			id: "some-order-id",
			side: Side.SELL,
			size,
			stopPrice,
			price,
		});
		const stopOrder = response.done[0] as IStopLimitOrder;
		assert.equal(stopOrder.type, OrderType.STOP_LIMIT);
		assert.equal(stopOrder.side, Side.SELL);
		assert.equal(stopOrder.size.toNumber(), size.toNumber());
		assert.equal(stopOrder.stopPrice.toNumber(), stopPrice.toNumber());
		assert.equal(stopOrder.price.toNumber(), price.toNumber());
		assert.equal(response.err, null);
		assert.equal(response.quantityLeft.toNumber(), 2);
	}
});

/**
 * OCO Order:
 *    Buy: price < marketPrice < stopPrice
 *    Sell: price > marketPrice > stopPrice
 */
void test("test oco order", () => {
	const ob = new OrderBook({ experimentalConditionalOrders: true });

	addDepth(ob, "", 2);
	// We need to create at least on maket order in order to set
	// the market price
	ob.market({ side: Side.BUY, size: BigNumber(3), id: "some-fake-order" });
	assert.equal(ob.marketPrice.toNumber(), 110);

	const validate = (
		orderId: string,
		side: Side,
		price: BigNumber,
		stopPrice: BigNumber,
		stopLimitPrice: BigNumber,
		expect: ERROR | ((response: IProcessOrder) => void),
	): void => {
		const order = ob.oco({
			id: orderId,
			side,
			size: BigNumber(1),
			price,
			stopPrice,
			stopLimitPrice,
			stopLimitTimeInForce: TimeInForce.GTC,
		});
		if (typeof expect === "function") {
			expect(order);
		} else {
			assert.equal(order.err?.message, ErrorMessages[expect]);
			assert.equal(order.err?.code, ErrorCodes[expect]);
		}
	};

	// Test OCO Buy
	// wrong stopPrice
	validate(
		"fake-id",
		Side.BUY,
		ob.marketPrice.minus(10),
		ob.marketPrice.minus(10),
		ob.marketPrice,
		ERROR.INVALID_CONDITIONAL_ORDER,
	);
	// wrong price
	validate(
		"fake-id",
		Side.BUY,
		ob.marketPrice.plus(10),
		ob.marketPrice.plus(10),
		ob.marketPrice,
		ERROR.INVALID_CONDITIONAL_ORDER,
	);

	// Here marketPrice is 110, lowest sell is 110 and highest buy is 90
	// valid OCO with limit to 100 and stopLimit to 120
	validate(
		"oco-buy-1",
		Side.BUY,
		BigNumber(100),
		BigNumber(120),
		BigNumber(121),
		(response) => {
			const order = response.done[0] as IStopLimitOrder;
			assert.equal(order.type, OrderType.STOP_LIMIT);
			assert.equal(order.side, Side.BUY);
			assert.equal(order.stopPrice.isEqualTo(120), true);
			assert.equal(order.price.isEqualTo(121), true);
			assert.equal(order.isOCO, true);
			// The limit oco must be the only one inserted in the price level 100
			// @ts-expect-error bids is private
			assert.equal(ob.bids.maxPriceQueue()?.price().toNumber(), 100);
			// @ts-expect-error bids is private
			assert.equal(ob.bids.maxPriceQueue()?.tail()?.id, "oco-buy-1");
		},
	);

	// Here marketPrice is 110, lowest sell is 110 and highest buy is 90
	// valid OCO with limit to 100 and stopLimit to 120
	validate(
		"oco-buy-2",
		Side.BUY,
		BigNumber(100),
		BigNumber(120),
		BigNumber(121),
		(response) => {
			const order = response.done[0] as IStopLimitOrder;
			assert.equal(order.type, OrderType.STOP_LIMIT);
			assert.equal(order.side, Side.BUY);
			assert.equal(order.stopPrice.isEqualTo(120), true);
			assert.equal(order.price.isEqualTo(121), true);
			assert.equal(order.isOCO, true);
			// The limit oco must be the only one inserted in the price level 100
			// @ts-expect-error bids is private
			assert.equal(ob.bids.maxPriceQueue()?.price().toNumber(), 100);
			// @ts-expect-error bids is private
			assert.equal(ob.bids.maxPriceQueue()?.tail()?.id, "oco-buy-2");
		},
	);

	// Test OCO Sell
	// wrong stopPrice
	validate(
		"fake-id",
		Side.SELL,
		ob.marketPrice.plus(10),
		ob.marketPrice.plus(10),
		ob.marketPrice,
		ERROR.INVALID_CONDITIONAL_ORDER,
	);
	// wrong price
	validate(
		"fake-id",
		Side.SELL,
		ob.marketPrice.minus(10),
		ob.marketPrice.minus(10),
		ob.marketPrice,
		ERROR.INVALID_CONDITIONAL_ORDER,
	);

	// Here marketPrice is 110, lowest sell is 110 and highest buy is 100
	// valid OCO with limit to 120 and stopLimit to 100
	validate(
		"oco-sell-1",
		Side.SELL,
		BigNumber(120),
		BigNumber(100),
		BigNumber(99),
		(response) => {
			const order = response.done[0] as IStopLimitOrder;
			assert.equal(order.type, OrderType.STOP_LIMIT);
			assert.equal(order.side, Side.SELL);
			assert.equal(order.stopPrice.toNumber() === 100, true);
			assert.equal(order.price.toNumber() === 99, true);
			assert.equal(order.isOCO, true);
			// The limit oco must be in the tail of the price level 120
			// @ts-expect-error bids is private
			assert.equal(ob.asks._prices[120].tail()?.id === "oco-sell-1", true);
		},
	);

	//  Here marketPrice is 110, lowest sell is 110 and highest buy is 90
	//  valid OCO with limit to 120 and stopLimit to 100
	validate(
		"oco-sell-2",
		Side.SELL,
		BigNumber(120),
		BigNumber(100),
		BigNumber(99),
		(response) => {
			const order = response.done[0] as IStopLimitOrder;
			assert.equal(order.type, OrderType.STOP_LIMIT);
			assert.equal(order.side, Side.SELL);
			assert.equal(order.stopPrice.toNumber() === 100, true);
			assert.equal(order.price.toNumber() === 99, true);
			assert.equal(order.isOCO, true);
			// The limit oco must be in the tail of the price level 120
			// @ts-expect-error bids is private
			assert.equal(ob.asks._prices[120].tail()?.id === "oco-sell-2", true);
		},
	);

	// Removing the limit order should remove also the stop limit
	const response = ob.cancel("oco-sell-2");
	assert.equal(response?.order.id, "oco-sell-2");
	assert.equal(response?.stopOrder?.id, "oco-sell-2");

	// Recreate the same OCO with the createOrder method
	{
		const response = ob.createOrder({
			id: "oco-sell-2",
			type: OrderType.OCO,
			size: BigNumber(1),
			side: Side.SELL,
			price: BigNumber(120),
			stopPrice: BigNumber(100),
			stopLimitPrice: BigNumber(99),
		});
		const order = response.done[0] as IStopLimitOrder;
		assert.equal(order.type, OrderType.STOP_LIMIT);
		assert.equal(order.side, Side.SELL);
		assert.equal(order.stopPrice.toNumber() === 100, true);
		assert.equal(order.price.toNumber() === 99, true);
		assert.equal(order.isOCO, true);
		// The limit oco must be in the tail of the price level 120
		// @ts-expect-error bids is private
		assert.equal(ob.asks._prices[120].tail()?.id === "oco-sell-2", true);
	}

	{
		const response = ob.market({ side: Side.SELL, size: BigNumber(1) });
		// market order match against the limit order oco-buy-1 and activate the two stop limit
		// orders of the oco sell.
		assert.equal(response.done[0]?.id === "oco-buy-1", true);
		assert.equal(response.activated[0]?.id === "oco-sell-1", true);
		assert.equal(response.activated[1]?.id === "oco-sell-2", true);

		// The first stop limit oco-sell-1 match against the limit oco-buy-2
		assert.equal(response.done[1]?.id === "oco-buy-2", true);
		assert.equal(response.done[2]?.id === "oco-sell-1", true);

		// While the second stop limit oco-sell-2 go to the order book
		assert.equal(response.partial?.id === "oco-sell-2", true);
		assert.equal(response.partialQuantityProcessed.toNumber(), 0);

		// Both the side of the stop book must be empty
		// @ts-expect-error stopBook is private
		assert.equal(ob.stopBook.asks._priceTree.length, 0);
		// @ts-expect-error stopBook is private
		assert.equal(ob.stopBook.bids._priceTree.length, 0);
	}
});

void test("test modify", () => {
	const ob = new OrderBook();

	addDepth(ob, "", 2);

	const initialPrice1 = BigNumber(52);
	const initialSize1 = BigNumber(1000);
	const initialPrice2 = BigNumber(200);
	const initialSize2 = BigNumber(1000);
	ob.limit({
		side: Side.BUY,
		id: "first-order",
		size: initialSize1,
		price: initialPrice1,
	});
	ob.limit({
		side: Side.SELL,
		id: "second-order",
		size: initialSize2,
		price: initialPrice2,
	});

	{
		// SIDE BUY
		const newSize = BigNumber(990);
		// Test update size
		let response = ob.modify("first-order", { size: newSize });
		assert.equal(response?.done.length, 0);
		assert.equal(response?.err, null);
		assert.equal(response?.quantityLeft, newSize);

		// Test passing an invalid price
		response = ob.modify("first-order", { price: BigNumber(0) });
		assert.equal(
			response?.err?.message,
			ErrorMessages.INVALID_PRICE_OR_QUANTITY,
		);
		assert.equal(response?.err?.code, ErrorCodes.INVALID_PRICE_OR_QUANTITY);

		// Test passing an invalid size
		response = ob.modify("first-order", { size: BigNumber(-1) });
		assert.equal(
			response?.err?.message,
			ErrorMessages.INVALID_PRICE_OR_QUANTITY,
		);
		assert.equal(response?.err?.code, ErrorCodes.INVALID_PRICE_OR_QUANTITY);

		// Test passing an invalid size and price
		response = ob.modify("first-order", {
			size: BigNumber(-1),
			price: BigNumber(0),
		});
		assert.equal(
			response?.err?.message,
			ErrorMessages.INVALID_PRICE_OR_QUANTITY,
		);
		assert.equal(response?.err?.code, ErrorCodes.INVALID_PRICE_OR_QUANTITY);

		// Test passing an invalid price
		response = ob.modify("first-order", { price: BigNumber(0) });
		assert.equal(
			response?.err?.message,
			ErrorMessages.INVALID_PRICE_OR_QUANTITY,
		);
		assert.equal(response?.err?.code, ErrorCodes.INVALID_PRICE_OR_QUANTITY);

		// Test passing an invalid size
		response = ob.modify("first-order", { size: BigNumber(-1) });
		assert.equal(
			response?.err?.message,
			ErrorMessages.INVALID_PRICE_OR_QUANTITY,
		);
		assert.equal(response?.err?.code, ErrorCodes.INVALID_PRICE_OR_QUANTITY);

		// Test modify without passing size and price
		// @ts-expect-error missing size and/or price
		response = ob.modify("first-order");
		assert.equal(
			response?.err?.message,
			ErrorMessages.INVALID_PRICE_OR_QUANTITY,
		);
		assert.equal(response?.err?.code, ErrorCodes.INVALID_PRICE_OR_QUANTITY);

		// Test update price
		const newPrice = 82;
		response = ob.modify("first-order", {
			price: BigNumber(newPrice),
			size: BigNumber(newSize),
		});
		assert.equal(response?.done.length, 0);
		assert.equal(response?.err, null);
		assert.equal(response?.quantityLeft.toNumber(), newSize.toNumber());
		assert.equal(ob.order("first-order")?.price.toNumber(), newPrice);

		// @ts-expect-error properties bids and _priceTree are private
		const bookOrdersSize = ob.asks._priceTree.values
			.filter((queue) => queue.price().toNumber() <= 130)
			.map((queue) =>
				queue
					.toArray()
					.reduce(
						(acc: BigNumber, curr: LimitOrder) => acc.plus(curr.size),
						BigNumber(0),
					),
			)
			.reduce(
				(acc: BigNumber, curr: BigNumber) => acc.plus(curr),
				BigNumber(0),
			);

		// Test modify price order that cross the market price and don't fill completely
		response = ob.modify("first-order", { price: BigNumber(130) });
		const completedOrders = response?.done.map((order) => order.id);
		assert.equal(
			completedOrders?.join(),
			["sell-100", "sell-110", "sell-120", "sell-130"].join(),
		);
		assert.equal(response?.partial?.id, "first-order");
		assert.equal(
			response?.partial?.size.toNumber(),
			newSize.minus(bookOrdersSize).toNumber(),
		);
		assert.equal(
			response?.partialQuantityProcessed.toNumber(),
			bookOrdersSize.toNumber(),
		);
		assert.equal(
			response?.quantityLeft.toNumber(),
			newSize.minus(bookOrdersSize).toNumber(),
		);
	}

	{
		// SIDE SELL
		const newSize = 990;
		// Test update size
		let response = ob.modify("second-order", { size: BigNumber(newSize) });
		assert.equal(response?.done.length, 0);
		assert.equal(response?.err, null);
		assert.equal(response?.quantityLeft.toNumber(), newSize);

		// Test passing an invalid price
		response = ob.modify("second-order", { price: BigNumber(0) });
		assert.equal(
			response?.err?.message,
			ErrorMessages.INVALID_PRICE_OR_QUANTITY,
		);
		assert.equal(response?.err?.code, ErrorCodes.INVALID_PRICE_OR_QUANTITY);

		// Test passing an invalid size
		response = ob.modify("second-order", { size: BigNumber(-1) });
		assert.equal(
			response?.err?.message,
			ErrorMessages.INVALID_PRICE_OR_QUANTITY,
		);
		assert.equal(response?.err?.code, ErrorCodes.INVALID_PRICE_OR_QUANTITY);

		// Test passing an invalid size and price
		response = ob.modify("second-order", {
			size: BigNumber(-1),
			price: BigNumber(0),
		});
		assert.equal(
			response?.err?.message,
			ErrorMessages.INVALID_PRICE_OR_QUANTITY,
		);
		assert.equal(response?.err?.code, ErrorCodes.INVALID_PRICE_OR_QUANTITY);

		// Test passing an invalid price
		response = ob.modify("second-order", { price: BigNumber(0) });
		assert.equal(
			response?.err?.message,
			ErrorMessages.INVALID_PRICE_OR_QUANTITY,
		);
		assert.equal(response?.err?.code, ErrorCodes.INVALID_PRICE_OR_QUANTITY);

		// Test passing an invalid size
		response = ob.modify("second-order", { size: BigNumber(-1) });
		assert.equal(
			response?.err?.message,
			ErrorMessages.INVALID_PRICE_OR_QUANTITY,
		);
		assert.equal(response?.err?.code, ErrorCodes.INVALID_PRICE_OR_QUANTITY);

		// Test modify without passing size and price
		// @ts-expect-error missing size and/or price
		response = ob.modify("second-order");
		assert.equal(
			response?.err?.message,
			ErrorMessages.INVALID_PRICE_OR_QUANTITY,
		);
		assert.equal(response?.err?.code, ErrorCodes.INVALID_PRICE_OR_QUANTITY);

		// Test update price
		const newPrice = 250;
		response = ob.modify("second-order", {
			price: BigNumber(newPrice),
			size: BigNumber(newSize),
		});
		assert.equal(response?.done.length, 0);
		assert.equal(response?.err, null);
		assert.equal(response?.quantityLeft.toNumber(), newSize);
		assert.equal(ob.order("second-order")?.price.toNumber(), newPrice);

		// @ts-expect-error properties bids and _priceTree are private
		const bookOrdersSize = ob.bids._priceTree.values
			.filter((queue) => queue.price().isGreaterThanOrEqualTo(80))
			.map((queue) =>
				queue
					.toArray()
					.reduce(
						(acc: BigNumber, curr: LimitOrder) => acc.plus(curr.size),
						BigNumber(0),
					),
			)
			.reduce(
				(acc: BigNumber, curr: BigNumber) => acc.plus(curr),
				BigNumber(0),
			);

		// Test modify price order that cross the market price
		response = ob.modify("second-order", { price: BigNumber(80) });
		const completedOrders = response?.done.map((order) => order.id);
		assert.equal(
			completedOrders?.join(),
			["first-order", "buy-90", "buy-80"].join(),
		);
		assert.equal(response?.partial?.id, "second-order");
		assert.equal(
			response?.partial?.size.toNumber(),
			newSize - bookOrdersSize.toNumber(),
		);
		assert.equal(
			response?.partialQuantityProcessed.toNumber(),
			bookOrdersSize.toNumber(),
		);
		assert.equal(
			response?.quantityLeft.toNumber(),
			newSize - bookOrdersSize.toNumber(),
		);
	}

	// Test modify a non-existent order without passing size
	const resp = ob.modify("non-existent-order", { price: BigNumber(123) });
	assert.equal(resp.err?.message, ErrorMessages.ORDER_NOT_FOUND);
	assert.equal(resp.err?.code, ErrorCodes.ORDER_NOT_FOUND);
	assert.equal(resp.quantityLeft.toNumber(), 0);
});

void test("test priceCalculation", () => {
	const ob = new OrderBook();

	addDepth(ob, "05-", 10);
	addDepth(ob, "10-", 10);
	addDepth(ob, "15-", 10);

	const calc1 = ob.calculateMarketPrice(Side.BUY, BigNumber(115));

	assert.equal(calc1.err === null, true);
	assert.equal(calc1.price.toNumber(), 13150);

	const calc2 = ob.calculateMarketPrice(Side.BUY, BigNumber(200));

	assert.equal(calc2.err?.message, ErrorMessages.INSUFFICIENT_QUANTITY);
	assert.equal(calc2.err?.code, ErrorCodes.INSUFFICIENT_QUANTITY);
	assert.equal(calc2.price.toNumber(), 18000);

	const calc3 = ob.calculateMarketPrice(Side.SELL, BigNumber(115));

	assert.equal(calc3.err === null, true);
	assert.equal(calc3.price.toNumber(), 8700);

	const calc4 = ob.calculateMarketPrice(Side.SELL, BigNumber(200));

	assert.equal(calc4.err?.message, ErrorMessages.INSUFFICIENT_QUANTITY);
	assert.equal(calc4.err?.code, ErrorCodes.INSUFFICIENT_QUANTITY);
	assert.equal(calc4.price.toNumber(), 10500);
});

void test("orderbook enableJournaling option", () => {
	const ob = new OrderBook({ enableJournaling: true });

	{
		const response = ob.limit({
			side: Side.BUY,
			id: "first-order",
			size: BigNumber(50),
			price: BigNumber(100),
		});
		assert.equal(response.log?.opId, 1);
		assert.equal(typeof response.log?.ts, "number");
		assert.equal(response.log?.op, "l");
		assert.deepStrictEqual(response.log?.o, {
			side: Side.BUY,
			id: "first-order",
			size: BigNumber(50),
			price: BigNumber(100),
		});
	}

	{
		const response = ob.market({ side: Side.BUY, size: BigNumber(50) });
		assert.equal(response.log?.opId, 2);
		assert.equal(typeof response.log?.ts, "number");
		assert.equal(response.log?.op, "m");
		assert.deepStrictEqual(response.log?.o, {
			side: Side.BUY,
			size: BigNumber(50),
		});
	}

	{
		const response = ob.modify("first-order", { size: BigNumber(55) });
		assert.equal(response.log?.opId, 3);
		assert.equal(typeof response.log?.ts, "number");
		assert.equal(response.log?.op, "u");
		assert.deepStrictEqual(response.log?.o, {
			orderID: "first-order",
			orderUpdate: { size: BigNumber(55) },
		});
	}

	{
		const response = ob.cancel("first-order");
		assert.equal(response?.log?.opId, 4);
		assert.equal(typeof response?.log?.ts, "number");
		assert.equal(response?.log?.op, "d");
		assert.deepStrictEqual(response?.log?.o, {
			orderID: "first-order",
		});
	}
});

void test("orderbook replayJournal", () => {
	const ob = new OrderBook({
		enableJournaling: true,
		experimentalConditionalOrders: true,
	});

	const journal: JournalLog[] = [];

	addDepth(ob, "", 2, journal);

	{
		// Add Market Order
		const response = ob.market({ side: Side.BUY, size: BigNumber(3) });
		if (response.log != null) journal.push(response.log);
	}

	{
		// Add Limit Order
		const response = ob.limit({
			side: Side.BUY,
			id: "limit-order-b100",
			size: BigNumber(1),
			price: BigNumber(100),
		});
		if (response.log != null) journal.push(response.log);
	}

	{
		// Add Stop Market BUY Order
		const response = ob.stopMarket({
			side: Side.BUY,
			size: BigNumber(1),
			stopPrice: BigNumber(120),
		});
		if (response.log != null) journal.push(response.log);
	}

	{
		// Add Stop Market SELL Order
		const response = ob.stopMarket({
			side: Side.SELL,
			size: BigNumber(1),
			stopPrice: BigNumber(80),
		});
		if (response.log != null) journal.push(response.log);
	}

	{
		// Add Stop Limit BUY Order
		const response = ob.stopLimit({
			side: Side.BUY,
			id: "stop-limit-order-b130",
			size: BigNumber(1),
			price: BigNumber(130),
			stopPrice: BigNumber(125),
		});
		if (response.log != null) journal.push(response.log);
	}

	{
		// Add Stop Limit SELL Order
		const response = ob.stopLimit({
			side: Side.SELL,
			id: "stop-limit-order-b70",
			size: BigNumber(1),
			price: BigNumber(70),
			stopPrice: BigNumber(75),
		});
		if (response.log != null) journal.push(response.log);
	}

	{
		// Add OCO BUY Order
		const response = ob.oco({
			side: Side.BUY,
			id: "oco-order-b-90-130/140",
			size: BigNumber(1),
			price: BigNumber(90),
			stopPrice: BigNumber(130),
			stopLimitPrice: BigNumber(140),
		});
		if (response.log != null) journal.push(response.log);
	}

	{
		// Add OCO SELL Order
		const response = ob.oco({
			side: Side.SELL,
			id: "oco-order-s-130-90/80",
			size: BigNumber(1),
			price: BigNumber(130),
			stopPrice: BigNumber(90),
			stopLimitPrice: BigNumber(80),
		});
		if (response.log != null) journal.push(response.log);
	}

	{
		// Modify and delete the order
		const modifyOrder = ob.modify("limit-order-b100", { size: BigNumber(2) });
		if (modifyOrder.log != null) journal.push(modifyOrder.log);
		const deleteOrder = ob.cancel("limit-order-b100");
		if (deleteOrder?.log != null) journal.push(deleteOrder.log);
	}

	const ob2 = new OrderBook({ journal, experimentalConditionalOrders: true });

	assert.equal(ob.toString(), ob2.toString());
	assert.equal(
		// @ts-expect-error stopBook is private
		ob.stopBook.bids._priceTree.length,
		// @ts-expect-error stopBook is private
		ob2.stopBook.bids._priceTree.length,
	);
	assert.equal(
		// @ts-expect-error stopBook is private
		ob.stopBook.bids._priceTree.keys.join(),
		// @ts-expect-error stopBook is private
		ob2.stopBook.bids._priceTree.keys.join(),
	);
	assert.equal(
		// @ts-expect-error stopBook is private
		ob.stopBook.asks._priceTree.length,
		// @ts-expect-error stopBook is private
		ob2.stopBook.asks._priceTree.length,
	);
	assert.equal(
		// @ts-expect-error stopBook is private
		ob.stopBook.asks._priceTree.keys.join(),
		// @ts-expect-error stopBook is private
		ob2.stopBook.asks._priceTree.keys.join(),
	);
});

void test("orderbook replayJournal test wrong journal", () => {
	// Test valid journal log that is not an array
	try {
		const journalLog: JournalLog = {
			opId: 1,
			ts: Date.now(),
			op: "d",
			o: { orderID: "bar" },
		};
		// @ts-expect-error journal log must be an array
		const ob = new OrderBook({ journal: journalLog });
	} catch (error) {
		assert.equal(error?.message, ErrorMessages.INVALID_JOURNAL_LOG);
		assert.equal(error?.code, ErrorCodes.INVALID_JOURNAL_LOG);
	}

	// Test wrong op in journal log
	try {
		const wrongOp = [
			{
				ts: Date.now(),
				op: "x",
				o: { foo: "bar" },
			},
		];
		// @ts-expect-error invalid "op" provided
		const ob = new OrderBook({ journal: wrongOp });
	} catch (error) {
		assert.equal(error?.message, ErrorMessages.INVALID_JOURNAL_LOG);
		assert.equal(error?.code, ErrorCodes.INVALID_JOURNAL_LOG);
	}

	// Test wrong market order journal log
	try {
		const wrongOp = [
			{
				ts: Date.now(),
				op: "m",
				o: { foo: "bar" },
			},
		];
		// @ts-expect-error invalid market order "o" prop in journal log
		const ob = new OrderBook({ journal: wrongOp });
	} catch (error) {
		assert.equal(error?.message, ErrorMessages.INVALID_JOURNAL_LOG);
		assert.equal(error?.code, ErrorCodes.INVALID_JOURNAL_LOG);
	}

	// Test wrong limit order journal log
	try {
		const wrongOp = [
			{
				ts: Date.now(),
				op: "l",
				o: { foo: "bar" },
			},
		];
		// @ts-expect-error invalid limit order "o" prop in journal log
		const ob = new OrderBook({ journal: wrongOp });
	} catch (error) {
		assert.equal(error?.message, ErrorMessages.INVALID_JOURNAL_LOG);
		assert.equal(error?.code, ErrorCodes.INVALID_JOURNAL_LOG);
	}

	// Test wrong market order journal log
	try {
		const wrongOp = [
			{
				ts: Date.now(),
				op: "sm",
				o: { foo: "bar" },
			},
		];
		// @ts-expect-error invalid market order "o" prop in journal log
		const ob = new OrderBook({ journal: wrongOp });
	} catch (error) {
		assert.equal(error?.message, ErrorMessages.INVALID_JOURNAL_LOG);
		assert.equal(error?.code, ErrorCodes.INVALID_JOURNAL_LOG);
	}

	// Test wrong market order journal log
	try {
		const wrongOp = [
			{
				ts: Date.now(),
				op: "sl",
				o: { foo: "bar" },
			},
		];
		// @ts-expect-error invalid market order "o" prop in journal log
		const ob = new OrderBook({ journal: wrongOp });
	} catch (error) {
		assert.equal(error?.message, ErrorMessages.INVALID_JOURNAL_LOG);
		assert.equal(error?.code, ErrorCodes.INVALID_JOURNAL_LOG);
	}

	// Test wrong oco order journal log
	try {
		const wrongOp = [
			{
				ts: Date.now(),
				op: "oco",
				o: { foo: "bar" },
			},
		];
		// @ts-expect-error invalid market order "o" prop in journal log
		const ob = new OrderBook({ journal: wrongOp });
	} catch (error) {
		assert.equal(error?.message, ErrorMessages.INVALID_JOURNAL_LOG);
		assert.equal(error?.code, ErrorCodes.INVALID_JOURNAL_LOG);
	}

	// Test wrong update order journal log
	try {
		const wrongOp = [
			{
				ts: Date.now(),
				op: "u",
				o: { foo: "bar" },
			},
		];
		// @ts-expect-error invalid update order "o" prop in journal log
		const ob = new OrderBook({ journal: wrongOp });
	} catch (error) {
		assert.equal(error?.message, ErrorMessages.INVALID_JOURNAL_LOG);
		assert.equal(error?.code, ErrorCodes.INVALID_JOURNAL_LOG);
	}

	// Test wrong delete order journal log
	try {
		const wrongOp = [
			{
				ts: Date.now(),
				op: "d",
				o: { foo: "bar" },
			},
		];
		// @ts-expect-error invalid delete order "o" prop in journal log
		const ob = new OrderBook({ journal: wrongOp });
	} catch (error) {
		assert.equal(error?.message, ErrorMessages.INVALID_JOURNAL_LOG);
		assert.equal(error?.code, ErrorCodes.INVALID_JOURNAL_LOG);
	}
});

void test("orderbook test snapshot", () => {
	const ob = new OrderBook({ experimentalConditionalOrders: true });
	const addStopOrder = (
		side: Side,
		orderId: string,
		stopPrice: number,
	): void => {
		ob.createOrder({
			id: orderId,
			type: OrderType.STOP_LIMIT,
			side,
			size: BigNumber(10),
			price: BigNumber(stopPrice),
			stopPrice: BigNumber(stopPrice),
			timeInForce: TimeInForce.GTC,
		});
	};
	// Inizialize order book with some orders
	addDepth(ob, "", 10);

	// Add some stop orders
	//  Start with SELL side
	addStopOrder(Side.SELL, "sell-1", 110);
	addStopOrder(Side.SELL, "sell-2", 110); // Same price as before
	addStopOrder(Side.SELL, "sell-3", 120);
	addStopOrder(Side.SELL, "sell-4", 130);
	addStopOrder(Side.SELL, "sell-5", 140);

	// Test BUY side
	addStopOrder(Side.BUY, "buy-1", 100);
	addStopOrder(Side.BUY, "buy-2", 100); // Same price as before
	addStopOrder(Side.BUY, "buy-3", 90);
	addStopOrder(Side.BUY, "buy-4", 80);
	addStopOrder(Side.BUY, "buy-5", 70);

	const snapshot = ob.snapshot();

	assert.equal(Array.isArray(snapshot.asks), true);
	assert.equal(Array.isArray(snapshot.bids), true);

	assert.equal(Array.isArray(snapshot.stopBook.asks), true);
	assert.equal(Array.isArray(snapshot.stopBook.bids), true);

	assert.equal(typeof snapshot.ts, "number");
	snapshot.asks.forEach((level) => {
		assert.equal(typeof level.price.toNumber(), "number");
		assert.equal(Array.isArray(level.orders), true);
		level.orders.forEach((order) => {
			assert.equal(typeof order.id, "string");
			assert.equal(order.type, OrderType.LIMIT);
			assert.equal(order.side, Side.SELL);
			assert.equal(order.size.toNumber(), 10);
			assert.equal(order.origSize.toNumber(), 10);
		});
	});

	snapshot.bids.forEach((level) => {
		assert.equal(typeof level.price.toNumber(), "number");
		assert.equal(Array.isArray(level.orders), true);
		level.orders.forEach((order) => {
			assert.equal(typeof order.id, "string");
			assert.equal(order.type, OrderType.LIMIT);
			assert.equal(order.side, Side.BUY);
			assert.equal(order.size.toNumber(), 10);
			assert.equal(order.origSize.toNumber(), 10);
		});
	});

	snapshot.stopBook.asks.forEach((level) => {
		assert.equal(typeof level.price.toNumber(), "number");
		assert.equal(Array.isArray(level.orders), true);
		level.orders.forEach((order) => {
			assert.equal(typeof order.id, "string");
			assert.equal(order.type, OrderType.STOP_LIMIT);
			assert.equal(order.side, Side.BUY);
			assert.equal(order.size.toNumber(), 10);
			// @ts-expect-error we know exists for IStopLimitOrder
			assert.equal(typeof order.price.toNumber(), "number");
			assert.equal(typeof order.stopPrice.toNumber(), "number");
		});
	});

	snapshot.stopBook.bids.forEach((level) => {
		assert.equal(typeof level.price.toNumber(), "number");
		assert.equal(Array.isArray(level.orders), true);
		level.orders.forEach((order) => {
			assert.equal(typeof order.id, "string");
			assert.equal(order.type, OrderType.STOP_LIMIT);
			assert.equal(order.side, Side.BUY);
			assert.equal(order.size.toNumber(), 10);
			// @ts-expect-error we know exists for IStopLimitOrder
			assert.equal(typeof order.price.toNumber(), "number");
			assert.equal(typeof order.stopPrice.toNumber(), "number");
		});
	});
});

void test("orderbook restore from snapshot", () => {
	// Create a new orderbook with 3 orders for price levels and make a snapshot
	const journal: JournalLog[] = [];
	const ob = new OrderBook({
		enableJournaling: true,
		experimentalConditionalOrders: true,
	});

	const addStopOrder = (
		side: Side,
		orderId: string,
		stopPrice: number,
	): void => {
		ob.createOrder({
			id: orderId,
			type: OrderType.STOP_LIMIT,
			side,
			size: BigNumber(10),
			price: BigNumber(stopPrice),
			stopPrice: BigNumber(stopPrice),
			timeInForce: TimeInForce.GTC,
		});
	};

	// Inizialize order book with some orders
	addDepth(ob, "first-run-", 10, journal);
	addDepth(ob, "second-run-", 10, journal);
	addDepth(ob, "third-run-", 10, journal);

	// Add some stop orders
	// Test BUY side
	addStopOrder(Side.BUY, "buy-1", 100);
	addStopOrder(Side.BUY, "buy-2", 100); // Same price as before
	addStopOrder(Side.BUY, "buy-3", 90);
	addStopOrder(Side.BUY, "buy-4", 80);
	addStopOrder(Side.BUY, "buy-5", 70);

	//  Start with SELL side
	const prevMarketprice = ob.marketPrice;
	// @ts-expect-error we should hack the marketPrice in order to let stop order to be executed
	ob._marketPrice = BigNumber(150);
	addStopOrder(Side.SELL, "sell-1", 110);
	addStopOrder(Side.SELL, "sell-2", 110); // Same price as before
	addStopOrder(Side.SELL, "sell-3", 120);
	addStopOrder(Side.SELL, "sell-4", 130);
	addStopOrder(Side.SELL, "sell-5", 140);
	// @ts-expect-error restore marketPrice to the original market price
	ob._marketPrice = prevMarketprice;

	const snapshot = ob.snapshot();
	{
		// Create a new orderbook from the snapshot and check is the same as before
		const ob2 = new OrderBook({ snapshot, enableJournaling: true });

		assert.equal(ob.toString(), ob2.toString());
		assert.deepStrictEqual(ob.depth(), ob2.depth());
		assert.equal(
			// @ts-expect-error these are private properties
			ob.stopBook.bids
				.priceTree()
				.values.map((queue) => queue.toArray())
				.join(","),
			// @ts-expect-error these are private properties
			ob2.stopBook.bids
				.priceTree()
				.values.map((queue) => queue.toArray())
				.join(","),
		);
		assert.equal(
			// @ts-expect-error these are private properties
			ob.stopBook.asks
				.priceTree()
				.values.map((queue) => queue.toArray())
				.join(","),
			// @ts-expect-error these are private properties
			ob2.stopBook.asks
				.priceTree()
				.values.map((queue) => queue.toArray())
				.join(","),
		);

		// @ts-expect-error these are private properties
		Object.entries(ob.orders).forEach(([key, order]) => {
			// @ts-expect-error these are private properties
			assert.deepStrictEqual(order.toObject(), ob2.orders[key].toObject());
		});
		// @ts-expect-error these are private properties
		assert.equal(ob.asks.volume().toNumber(), ob2.asks.volume().toNumber());
		// @ts-expect-error these are private properties
		assert.equal(ob.bids.volume().toNumber(), ob2.bids.volume().toNumber());

		// @ts-expect-error these are private properties
		assert.equal(ob.asks.total().toNumber(), ob2.asks.total().toNumber());
		// @ts-expect-error these are private properties
		assert.equal(ob.bids.total().toNumber(), ob2.bids.total().toNumber());

		// @ts-expect-error these are private properties
		assert.equal(ob.asks.len().toNumber(), ob2.asks.len().toNumber());
		// @ts-expect-error these are private properties
		assert.equal(ob.bids.len().toNumber(), ob2.bids.len().toNumber());

		assert.equal(ob.lastOp, ob2.lastOp);

		const prev: Record<number, LimitOrder[]> = {};
		const restored: Record<number, LimitOrder[]> = {};

		// @ts-expect-error these are private properties
		ob.asks.priceTree().forEach((price: number, level: OrderQueue) => {
			prev[price] = level.toArray();
		});

		// @ts-expect-error these are private properties
		ob.bids.priceTree().forEach((price: number, level: OrderQueue) => {
			prev[price] = level.toArray();
		});

		// @ts-expect-error these are private properties
		ob2.asks.priceTree().forEach((price: number, level: OrderQueue) => {
			restored[price] = level.toArray();
		});

		// @ts-expect-error these are private properties
		ob2.bids.priceTree().forEach((price: number, level: OrderQueue) => {
			restored[price] = level.toArray();
		});

		Object.entries(prev).forEach(([price, orders]) => {
			assert.deepStrictEqual(
				orders.map((order) => order.toObject()),
				restored[price].map((order) => order.toObject()),
			);
		});

		const prevStopBook: Record<number, StopOrder[]> = {};
		const restoredStopBook: Record<number, StopOrder[]> = {};

		// @ts-expect-error these are private properties
		ob.stopBook.asks.priceTree().forEach((price: number, level: StopQueue) => {
			prevStopBook[price] = level.toArray();
		});

		// @ts-expect-error these are private properties
		ob.stopBook.bids.priceTree().forEach((price: number, level: StopQueue) => {
			prevStopBook[price] = level.toArray();
		});

		// @ts-expect-error these are private properties
		ob2.stopBook.asks.priceTree().forEach((price: number, level: StopQueue) => {
			restoredStopBook[price] = level.toArray();
		});

		// @ts-expect-error these are private properties
		ob2.stopBook.bids.priceTree().forEach((price: number, level: StopQueue) => {
			restoredStopBook[price] = level.toArray();
		});

		Object.entries(prevStopBook).forEach(([price, orders]) => {
			assert.deepStrictEqual(
				orders.map((order) => order.toObject()),
				restoredStopBook[price].map((order) => order.toObject()),
			);
		});

		// Compare also the snapshot from the original order book and the restored one
		const snapshot2 = ob2.snapshot();
		assert.deepStrictEqual(snapshot.asks, snapshot2.asks);
		assert.deepStrictEqual(snapshot.bids, snapshot2.bids);
		assert.deepStrictEqual(snapshot.stopBook.asks, snapshot2.stopBook.asks);
		assert.deepStrictEqual(snapshot.stopBook.bids, snapshot2.stopBook.bids);
	}

	{
		// Add three additional order to the original orderbook with journal
		const lastOp = ob.lastOp;
		addDepth(ob, "fourth-run-", 10, journal);
		addDepth(ob, "fifth-run-", 10, journal);
		addDepth(ob, "sixth-run-", 10, journal);

		const ob2 = new OrderBook({ snapshot, journal, enableJournaling: true });
		assert.equal(ob2.lastOp, lastOp + 30); // every run add 10 additional orders
	}
});

void test("orderbook restores market price from snapshot", () => {
	assert.equal(new OrderBook().snapshot().marketPrice.toNumber(), 0);

	const ob = new OrderBook();
	ob.limit({
		id: "ask-100",
		side: Side.SELL,
		size: BigNumber(2),
		price: BigNumber("100.00000001"),
	});
	ob.limit({
		id: "initial-trade",
		side: Side.BUY,
		size: BigNumber(1),
		price: BigNumber("100.00000001"),
	});

	const snapshot = ob.snapshot();
	const restored = new OrderBook({ snapshot });

	assert.equal(snapshot.marketPrice.toString(), "100.00000001");
	assert.equal(restored.marketPrice.toString(), "100.00000001");
});

void test("orderbook restores complete limit-order state from JSON", () => {
	const ob = new OrderBook();
	ob.limit({
		id: "ask-100",
		side: Side.SELL,
		size: BigNumber(3),
		price: BigNumber("100.00000001"),
	});
	ob.limit({
		id: "initial-trade",
		side: Side.BUY,
		size: BigNumber(1),
		price: BigNumber("100.00000001"),
	});
	ob.limit({
		id: "post-only",
		side: Side.BUY,
		size: BigNumber(2),
		price: BigNumber(90),
		postOnly: true,
	});

	const snapshot: SerializedSnapshot = JSON.parse(
		JSON.stringify(ob.snapshot()),
	);
	const restored = new OrderBook({ snapshot });

	assert.equal(restored.marketPrice.toString(), "100.00000001");
	assert.equal(restored.order("ask-100")?.size.toNumber(), 2);
	assert.equal(snapshot.bids[0].orders[0].postOnly, true);
	assert.equal(
		restored.modify("post-only", { price: BigNumber(110) }).err?.code,
		ErrorCodes.LIMIT_ORDER_POST_ONLY,
	);
	const response = restored.market({ side: Side.BUY, size: BigNumber(1) });
	assert.equal(response.err, null);
	assert.equal(response.partial?.id, "ask-100");
	assert.equal(restored.order("ask-100")?.size.toNumber(), 1);
});

void test("restored conditional orders use the snapshotted market price", () => {
	const buildScenario = (): OrderBook => {
		const ob = new OrderBook({ experimentalConditionalOrders: true });
		ob.limit({
			id: "ask-100",
			side: Side.SELL,
			size: BigNumber(2),
			price: BigNumber(100),
		});
		ob.limit({
			id: "initial-trade",
			side: Side.BUY,
			size: BigNumber(1),
			price: BigNumber(100),
		});
		for (const stopPrice of [95, 90, 50, 30]) {
			ob.stopMarket({
				id: `sell-stop-${stopPrice}`,
				side: Side.SELL,
				size: BigNumber(1),
				stopPrice: BigNumber(stopPrice),
			});
		}
		ob.limit({
			id: "bid-90",
			side: Side.BUY,
			size: BigNumber(5),
			price: BigNumber(90),
		});
		return ob;
	};
	const tradeAt90 = (ob: OrderBook, id: string): string[] =>
		ob
			.limit({
				id,
				side: Side.SELL,
				size: BigNumber(1),
				price: BigNumber(90),
			})
			.activated.map((order) => order.id);

	const control = buildScenario();
	const restored = new OrderBook({
		snapshot: buildScenario().snapshot(),
		experimentalConditionalOrders: true,
	});

	assert.deepStrictEqual(tradeAt90(control, "control-trade"), [
		"sell-stop-90",
		"sell-stop-95",
	]);
	assert.deepStrictEqual(tradeAt90(restored, "restored-trade"), [
		"sell-stop-90",
		"sell-stop-95",
	]);
});

void test("legacy snapshots are limited to non-conditional books", () => {
	const source = new OrderBook();
	source.limit({
		id: "bid-90",
		side: Side.BUY,
		size: BigNumber(2),
		price: BigNumber(90),
	});
	const toLegacySnapshot = (snapshot: Snapshot): LegacySnapshot => {
		const stripSnapshotState = (
			order: Snapshot["bids"][number]["orders"][number],
		) => {
			const {
				postOnly: _postOnly,
				ocoStopPrice: _ocoStopPrice,
				...legacy
			} = order;
			return legacy;
		};
		const { marketPrice: _marketPrice, ...legacySnapshot } = snapshot;
		return {
			...legacySnapshot,
			bids: snapshot.bids.map((level) => ({
				...level,
				orders: level.orders.map(stripSnapshotState),
			})),
			asks: snapshot.asks.map((level) => ({
				...level,
				orders: level.orders.map(stripSnapshotState),
			})),
		};
	};
	const legacySnapshot = toLegacySnapshot(source.snapshot());
	assertInvalidSnapshot(() => new OrderBook({ snapshot: legacySnapshot }));
	const restored = new OrderBook({
		snapshot: legacySnapshot,
		allowLegacySnapshot: true,
	});

	assert.deepStrictEqual(source.depth(), restored.depth());
	assert.equal(restored.marketPrice.toNumber(), 0);
	assert.equal(restored.snapshot().marketPrice.toNumber(), 0);
	assertInvalidSnapshot(
		() =>
			new OrderBook({
				snapshot: legacySnapshot,
				allowLegacySnapshot: true,
				experimentalConditionalOrders: true,
			}),
	);

	const conditionalSource = new OrderBook({
		experimentalConditionalOrders: true,
	});
	conditionalSource.stopMarket({
		id: "buy-stop-100",
		side: Side.BUY,
		size: BigNumber(1),
		stopPrice: BigNumber(100),
	});
	const legacyConditionalSnapshot = toLegacySnapshot(
		conditionalSource.snapshot(),
	);
	assertInvalidSnapshot(
		() =>
			new OrderBook({
				snapshot: legacyConditionalSnapshot,
				allowLegacySnapshot: true,
			}),
	);
});

void test("JSON snapshots preserve OCO linkage", () => {
	const source = new OrderBook({ experimentalConditionalOrders: true });
	source.limit({
		id: "ask-100",
		side: Side.SELL,
		size: BigNumber(1),
		price: BigNumber(100),
	});
	source.market({ side: Side.BUY, size: BigNumber(1) });
	source.oco({
		id: "oco",
		side: Side.SELL,
		size: BigNumber(1),
		price: BigNumber(110),
		stopPrice: BigNumber(90),
		stopLimitPrice: BigNumber(85),
	});

	const snapshot: SerializedSnapshot = JSON.parse(
		JSON.stringify(source.snapshot()),
	);
	assert.equal(snapshot.asks[0].orders[0].ocoStopPrice?.toString(), "90");
	const orphanedOco: SerializedSnapshot = JSON.parse(JSON.stringify(snapshot));
	orphanedOco.stopBook = { asks: [], bids: [] };
	assertInvalidSnapshot(
		() =>
			new OrderBook({
				snapshot: orphanedOco,
				experimentalConditionalOrders: true,
			}),
	);
	const restored = new OrderBook({
		snapshot,
		experimentalConditionalOrders: true,
	});
	const canceled = restored.cancel("oco");

	assert.equal(canceled?.order.id, "oco");
	assert.equal(canceled?.stopOrder?.id, "oco");
	assert.deepStrictEqual(restored.snapshot().stopBook, { asks: [], bids: [] });
});

void test("OCO only links stop legs to untouched resting limits", () => {
	const buildBook = (bidSize = 0): OrderBook => {
		const ob = new OrderBook({ experimentalConditionalOrders: true });
		ob.limit({
			id: "seed-ask",
			side: Side.SELL,
			size: BigNumber(1),
			price: BigNumber(100),
		});
		ob.market({ side: Side.BUY, size: BigNumber(1) });
		if (bidSize > 0) {
			ob.limit({
				id: "crossing-bid",
				side: Side.BUY,
				size: BigNumber(bidSize),
				price: BigNumber(105),
			});
		}
		return ob;
	};
	const restore = (ob: OrderBook): OrderBook =>
		new OrderBook({
			snapshot: ob.snapshot(),
			experimentalConditionalOrders: true,
		});

	const filled = buildBook(1);
	assert.equal(
		filled.oco({
			id: "filled-oco",
			side: Side.SELL,
			size: BigNumber(1),
			price: BigNumber(105),
			stopPrice: BigNumber(90),
			stopLimitPrice: BigNumber(85),
		}).err,
		null,
	);
	assert.equal(filled.order("filled-oco"), undefined);
	assert.deepStrictEqual(restore(filled).snapshot().stopBook, {
		asks: [],
		bids: [],
	});

	const partiallyFilled = buildBook(1);
	partiallyFilled.oco({
		id: "partial-oco",
		side: Side.SELL,
		size: BigNumber(2),
		price: BigNumber(105),
		stopPrice: BigNumber(90),
		stopLimitPrice: BigNumber(85),
	});
	const partialSnapshot = partiallyFilled.snapshot();
	assert.equal(partialSnapshot.asks[0].orders[0].ocoStopPrice, undefined);
	assert.equal(
		restore(partiallyFilled).order("partial-oco")?.size.toNumber(),
		1,
	);

	const immediateOrCancel = buildBook();
	immediateOrCancel.oco({
		id: "ioc-oco",
		side: Side.SELL,
		size: BigNumber(1),
		price: BigNumber(110),
		stopPrice: BigNumber(90),
		stopLimitPrice: BigNumber(85),
		timeInForce: TimeInForce.IOC,
	});
	assert.equal(immediateOrCancel.order("ioc-oco"), undefined);
	assert.deepStrictEqual(restore(immediateOrCancel).snapshot().stopBook, {
		asks: [],
		bids: [],
	});

	const modified = buildBook();
	modified.oco({
		id: "modified-oco",
		side: Side.SELL,
		size: BigNumber(1),
		price: BigNumber(110),
		stopPrice: BigNumber(90),
		stopLimitPrice: BigNumber(85),
	});
	assert.equal(
		modified.modify("modified-oco", { price: BigNumber(115) }).err,
		null,
	);
	assert.deepStrictEqual(modified.snapshot().stopBook, { asks: [], bids: [] });
	assert.equal(restore(modified).order("modified-oco")?.price.toNumber(), 115);
});

void test("orderbook rejects non-finite values before they enter snapshots", () => {
	const ob = new OrderBook({ experimentalConditionalOrders: true });
	ob.limit({
		id: "seed-ask",
		side: Side.SELL,
		size: BigNumber(1),
		price: BigNumber(100),
	});
	ob.market({ side: Side.BUY, size: BigNumber(1) });
	const infinity = BigNumber(Number.POSITIVE_INFINITY);

	assert.equal(
		ob.limit({
			id: "infinite-price",
			side: Side.BUY,
			size: BigNumber(1),
			price: infinity,
		}).err?.code,
		ErrorCodes.INVALID_PRICE,
	);
	assert.equal(
		ob.limit({
			id: "infinite-size",
			side: Side.BUY,
			size: infinity,
			price: BigNumber(90),
		}).err?.code,
		ErrorCodes.INVALID_QUANTITY,
	);
	assert.equal(
		ob.market({ side: Side.BUY, size: infinity }).err?.code,
		ErrorCodes.INSUFFICIENT_QUANTITY,
	);
	assert.equal(
		ob.stopMarket({
			id: "infinite-stop",
			side: Side.BUY,
			size: BigNumber(1),
			stopPrice: infinity,
		}).err?.code,
		ErrorCodes.INVALID_CONDITIONAL_ORDER,
	);
	assert.equal(
		ob.oco({
			id: "infinite-stop-limit",
			side: Side.SELL,
			size: BigNumber(1),
			price: BigNumber(110),
			stopPrice: BigNumber(90),
			stopLimitPrice: infinity,
		}).err?.code,
		ErrorCodes.INVALID_CONDITIONAL_ORDER,
	);
	ob.limit({
		id: "resting-limit",
		side: Side.BUY,
		size: BigNumber(1),
		price: BigNumber(90),
	});
	assert.equal(
		ob.modify("resting-limit", { price: infinity }).err?.code,
		ErrorCodes.INVALID_PRICE_OR_QUANTITY,
	);
	assert.doesNotThrow(
		() =>
			new OrderBook({
				snapshot: ob.snapshot(),
				experimentalConditionalOrders: true,
			}),
	);

	const invalidPostOnly = new OrderBook();
	assert.equal(
		invalidPostOnly.limit({
			id: "invalid-post-only",
			side: Side.BUY,
			size: BigNumber(1),
			price: BigNumber(90),
			// @ts-expect-error Runtime validation protects JavaScript consumers.
			postOnly: "false",
		}).err?.code,
		ErrorCodes.INVALID_POST_ONLY,
	);
	assert.doesNotThrow(
		() => new OrderBook({ snapshot: invalidPostOnly.snapshot() }),
	);
});

void test("orderbook validates current snapshot continuation fields", () => {
	const source = new OrderBook();
	source.limit({
		id: "post-only",
		side: Side.BUY,
		size: BigNumber(1),
		price: BigNumber(90),
		postOnly: true,
	});

	const missingPostOnly = source.snapshot();
	Reflect.deleteProperty(missingPostOnly.bids[0].orders[0], "postOnly");
	assertInvalidSnapshot(() => new OrderBook({ snapshot: missingPostOnly }));

	const malformedPostOnly = source.snapshot();
	(
		malformedPostOnly.bids[0].orders[0] as unknown as {
			postOnly: unknown;
		}
	).postOnly = "false";
	assertInvalidSnapshot(() => new OrderBook({ snapshot: malformedPostOnly }));

	const malformedSize = source.snapshot();
	(malformedSize.bids[0].orders[0] as unknown as { size: unknown }).size =
		"invalid";
	assertInvalidSnapshot(() => new OrderBook({ snapshot: malformedSize }));

	const conditionalSource = new OrderBook({
		experimentalConditionalOrders: true,
	});
	conditionalSource.stopMarket({
		id: "buy-stop",
		side: Side.BUY,
		size: BigNumber(1),
		stopPrice: BigNumber(100),
	});
	const malformedStopSize = conditionalSource.snapshot();
	(
		malformedStopSize.stopBook.bids[0].orders[0] as unknown as {
			size: unknown;
		}
	).size = "invalid";
	assertInvalidSnapshot(
		() =>
			new OrderBook({
				snapshot: malformedStopSize,
				experimentalConditionalOrders: true,
			}),
	);
});

void test("orderbook rejects invalid snapshot market prices", () => {
	const ob = new OrderBook();
	for (const marketPrice of [
		undefined,
		null,
		BigNumber(Number.NaN),
		BigNumber(Number.POSITIVE_INFINITY),
		BigNumber(-1),
		"invalid",
		Symbol("invalid"),
	]) {
		const snapshot = ob.snapshot();
		(snapshot as unknown as { marketPrice: unknown }).marketPrice = marketPrice;
		assertInvalidSnapshot(() => new OrderBook({ snapshot }));
	}
});

void test("orderbook test unreachable lines", () => {
	const ob = new OrderBook({ enableJournaling: true });
	addDepth(ob, "", 10);

	// test SELL side remove order with journal enabled
	const deleted = ob.cancel("sell-100");
	assert.equal(ob.lastOp, deleted?.log?.opId);
});
