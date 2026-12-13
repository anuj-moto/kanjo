import { describe, expect, it } from 'vitest';
import {
  APPROVAL_STATUSES,
  APPROVAL_STATUS_LABEL,
  LINE_STATUSES,
  LINE_STATUS_LABEL,
  ORDER_STATUSES,
  ORDER_STATUS_LABEL,
  PAYMENT_METHODS,
  PAYMENT_METHOD_LABEL,
  TABLE_STATES,
  TABLE_STATE_LABEL,
  TICKET_STATUSES,
  TICKET_STATUS_LABEL,
  VISIT_STATUSES,
  VISIT_STATUS_LABEL,
  isLiveLine,
  tableState,
  type LineStatus,
  type TableStateInput,
} from '../src';

// The Floor board's table states, most urgent first: order waiting, bill asked, ready, preparing, served, free.

const open = (billAskedAt: string | null = null): TableStateInput['visit'] => ({ status: 'open', billAskedAt });
const lines = (...statuses: LineStatus[]) => statuses.map((status) => ({ status }));
const ASKED = '2026-12-06T13:05:00.000Z';

describe('a table on the Floor board', () => {
  it('is free with no visit and no waiting order', () => {
    expect(tableState({ visit: null, waitingOrders: 0, lines: [] })).toBe('free');
  });

  it('is free once its visit is paid or closed empty: only an open visit counts', () => {
    expect(
      tableState({ visit: { status: 'paid', billAskedAt: ASKED }, waitingOrders: 0, lines: lines('served', 'served') }),
    ).toBe('free');
    expect(tableState({ visit: { status: 'empty', billAskedAt: null }, waitingOrders: 0, lines: [] })).toBe('free');
    expect(tableState({ visit: null, waitingOrders: 0, lines: lines('ready') })).toBe('free');
  });

  it('has an order waiting as soon as a guest orders, even before the table has a visit', () => {
    expect(tableState({ visit: null, waitingOrders: 1, lines: [] })).toBe('order_waiting');
    expect(tableState({ visit: null, waitingOrders: 3, lines: lines('waiting', 'waiting') })).toBe('order_waiting');
  });

  it('puts a waiting order before everything else at an open visit', () => {
    expect(tableState({ visit: open(ASKED), waitingOrders: 1, lines: lines('ready') })).toBe('order_waiting');
    expect(tableState({ visit: open(), waitingOrders: 1, lines: lines('ready', 'preparing') })).toBe('order_waiting');
    expect(tableState({ visit: open(), waitingOrders: 2, lines: lines('served') })).toBe('order_waiting');
    expect(tableState({ visit: { status: 'paid', billAskedAt: ASKED }, waitingOrders: 1, lines: [] })).toBe(
      'order_waiting',
    );
  });

  it('shows the bill asked for before any dish ready or being prepared', () => {
    expect(tableState({ visit: open(ASKED), waitingOrders: 0, lines: lines('served', 'served') })).toBe('bill_asked');
    expect(tableState({ visit: open(ASKED), waitingOrders: 0, lines: lines('ready', 'new', 'preparing') })).toBe(
      'bill_asked',
    );
    expect(tableState({ visit: open(ASKED), waitingOrders: 0, lines: [] })).toBe('bill_asked');
  });

  it('is ready when any live dish is ready, before those still being prepared', () => {
    expect(tableState({ visit: open(), waitingOrders: 0, lines: lines('ready') })).toBe('ready');
    expect(tableState({ visit: open(), waitingOrders: 0, lines: lines('preparing', 'ready', 'new', 'served') })).toBe(
      'ready',
    );
  });

  it('is preparing when a live dish is new or being prepared and none is ready', () => {
    expect(tableState({ visit: open(), waitingOrders: 0, lines: lines('new') })).toBe('preparing');
    expect(tableState({ visit: open(), waitingOrders: 0, lines: lines('preparing', 'served') })).toBe('preparing');
    expect(tableState({ visit: open(), waitingOrders: 0, lines: lines('served', 'new', 'cancelled') })).toBe(
      'preparing',
    );
  });

  it('is served when every live dish is served, or nothing is ordered yet', () => {
    expect(tableState({ visit: open(), waitingOrders: 0, lines: [] })).toBe('served');
    expect(tableState({ visit: open(), waitingOrders: 0, lines: lines('served', 'served') })).toBe('served');
  });

  it('counts only live dishes: waiting, cancelled and voided lines change nothing', () => {
    expect(tableState({ visit: open(), waitingOrders: 0, lines: lines('cancelled', 'voided') })).toBe('served');
    expect(
      tableState({ visit: open(), waitingOrders: 0, lines: lines('served', 'waiting', 'cancelled', 'voided') }),
    ).toBe('served');
    expect(tableState({ visit: open(), waitingOrders: 0, lines: lines('waiting') })).toBe('served');
    expect(isLiveLine('waiting')).toBe(false);
    expect(isLiveLine('cancelled')).toBe(false);
    expect(isLiveLine('voided')).toBe(false);
    for (const s of ['new', 'preparing', 'ready', 'served'] as const) expect(isLiveLine(s)).toBe(true);
  });

  it('follows the order of urgency for every mix of line statuses', () => {
    // Every subset of line statuses, with and without the bill asked and a waiting order.
    for (let mask = 0; mask < 1 << LINE_STATUSES.length; mask++) {
      const mix = LINE_STATUSES.filter((_, i) => mask & (1 << i));
      for (const asked of [null, ASKED]) {
        for (const waiting of [0, 1]) {
          const expected = waiting
            ? 'order_waiting'
            : asked
              ? 'bill_asked'
              : mix.includes('ready')
                ? 'ready'
                : mix.includes('new') || mix.includes('preparing')
                  ? 'preparing'
                  : 'served';
          expect(
            tableState({ visit: open(asked), waitingOrders: waiting, lines: lines(...mix) }),
            `${mix.join(',')} asked=${!!asked} waiting=${waiting}`,
          ).toBe(expected);
        }
      }
    }
  });
});

describe('the floor’s words', () => {
  it('has a label for every status, and only for those', () => {
    expect(Object.keys(VISIT_STATUS_LABEL).sort()).toEqual([...VISIT_STATUSES].sort());
    expect(Object.keys(ORDER_STATUS_LABEL).sort()).toEqual([...ORDER_STATUSES].sort());
    expect(Object.keys(LINE_STATUS_LABEL).sort()).toEqual([...LINE_STATUSES].sort());
    expect(Object.keys(TICKET_STATUS_LABEL).sort()).toEqual([...TICKET_STATUSES].sort());
    expect(Object.keys(APPROVAL_STATUS_LABEL).sort()).toEqual([...APPROVAL_STATUSES].sort());
    expect(Object.keys(PAYMENT_METHOD_LABEL).sort()).toEqual([...PAYMENT_METHODS].sort());
    expect(Object.keys(TABLE_STATE_LABEL).sort()).toEqual([...TABLE_STATES].sort());
  });

  it('says UPI counts with transfers, and uses the floor’s words', () => {
    expect(PAYMENT_METHOD_LABEL).toEqual({ cash: 'Cash', card: 'Card', upi_transfer: 'UPI or transfer' });
    expect(LINE_STATUS_LABEL.ready).toBe('Ready');
    expect(LINE_STATUS_LABEL.served).toBe('Served');
    expect(TABLE_STATE_LABEL.free).toBe('Free');
    expect(TABLE_STATE_LABEL.order_waiting).toBe('Order waiting');
  });
});
