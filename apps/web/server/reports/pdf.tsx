import path from 'node:path';
import type { ReactNode } from 'react';
import { Document, Font, Page, Path, StyleSheet, Svg, Text, View, renderToBuffer } from '@react-pdf/renderer';
import { MARK } from '@/components/kanjo/wordmark-paths';
import { FLOW_LABEL, HEAD_NAMES, formatRupees } from '@kanjo/core';
import { PRODUCT_NAME } from '@/lib/brand';
import type { Insights, TransactionRow, supplierReport, TrialBalance } from '../insights';
import type { ReportMeta } from './xlsx';
import { BarsChart, LinesChart, PDF_COLOURS } from './pdf-charts';

// The owner's exports as PDF: A4, ink on paper like the app, the Kanjō mark at the top and page numbers at the foot.
// Set in Inter, the app's own text face. Totals carry the accountant's single-over, double-under rule.

const fonts = path.join(process.cwd(), 'server/reports/fonts');
// Inter, as the app sets its text, the ₹ drawn by the face itself (OFL.txt beside the files).
Font.register({
  family: 'Inter',
  fonts: [
    { src: path.join(fonts, 'Inter-Regular.ttf') },
    { src: path.join(fonts, 'Inter-SemiBold.ttf'), fontWeight: 600 },
  ],
});
Font.registerHyphenationCallback((word) => [word]);

const INK = '#0a0a0b',
  MUTED = '#5c5f66',
  RULE = '#e4e4e7',
  FOREST = '#050506'; // black and neutrals; the royal blue only in the mark's bar, colour in the charts
// The mark on its 24pt tile, 0.56 of the tile high like the app icon (app/icon.svg), its width kept in proportion.
const MARK_H = 13.5,
  MARK_W = (MARK.width / MARK.height) * MARK_H;
const s = StyleSheet.create({
  // No page-wide line height: inherited by the fixed page-number footer, it breaks react-pdf's layout on long reports.
  page: { fontFamily: 'Inter', fontSize: 9, color: INK, paddingTop: 36, paddingBottom: 48, paddingHorizontal: 40 },
  head: { flexDirection: 'row', alignItems: 'center', marginBottom: 18 },
  mark: {
    width: 24,
    height: 24,
    borderRadius: 6,
    backgroundColor: FOREST,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 8,
  },
  markText: { color: '#ffffff', fontSize: 9.5, fontWeight: 600, letterSpacing: -0.4 },
  dot: { position: 'absolute', top: 4, right: 4, width: 3.5, height: 3.5, borderRadius: 2, backgroundColor: '#4c7dff' },
  title: { fontSize: 19, fontWeight: 600, letterSpacing: -0.4, color: INK },
  meta: { color: MUTED, marginTop: 3, lineHeight: 1.35 },
  section: { marginTop: 18 },
  h2: { fontSize: 11, fontWeight: 600, marginBottom: 6 },
  note: { color: MUTED, fontSize: 8, marginTop: 4, lineHeight: 1.35 },
  row: { flexDirection: 'row', borderBottomWidth: 0.5, borderBottomColor: RULE, paddingVertical: 4 },
  th: { flexDirection: 'row', borderBottomWidth: 0.75, borderBottomColor: INK, paddingBottom: 4, fontWeight: 600 },
  cell: { paddingRight: 6 },
  num: { textAlign: 'right', paddingRight: 0, paddingLeft: 6 },
  gap: { paddingLeft: 8 }, // a text column after a figure column
  tiles: { flexDirection: 'row', gap: 8 },
  tile: { flex: 1, borderWidth: 0.75, borderColor: RULE, borderRadius: 6, padding: 8 },
  tileLabel: { color: MUTED, fontSize: 8 },
  tileValue: { fontSize: 14, fontWeight: 600, marginTop: 3, letterSpacing: -0.3 },
  foot: {
    position: 'absolute',
    bottom: 22,
    left: 40,
    right: 40,
    flexDirection: 'row',
    justifyContent: 'space-between',
    color: MUTED,
    fontSize: 7.5,
  },
  chartBox: { borderWidth: 0.75, borderColor: RULE, borderRadius: 6, padding: 10, backgroundColor: '#ffffff' },
});

const human = (iso: string) =>
  new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(
    new Date(`${iso}T00:00:00Z`),
  );
const stamp = (d: Date) =>
  new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' }).format(d);
const money = (k: number | null | undefined) => (k === null || k === undefined ? '—' : formatRupees(k));

function Frame({
  meta,
  title,
  period,
  landscape,
  children,
}: {
  meta: ReportMeta;
  title: string;
  period?: string;
  landscape?: boolean;
  children: ReactNode;
}) {
  return (
    <Page size="A4" orientation={landscape ? 'landscape' : 'portrait'} style={s.page}>
      <View style={s.head}>
        <View style={s.mark}>
          <Svg width={MARK_W} height={MARK_H} viewBox={`0 0 ${MARK.width} ${MARK.height}`}>
            <Path d={MARK.k} fill="#ffffff" />
            <Path d={MARK.macron} fill="#4c7dff" />
          </Svg>
        </View>
        <Text style={{ fontWeight: 600, fontSize: 10 }}>{PRODUCT_NAME}</Text>
      </View>
      <Text style={s.title}>{title}</Text>
      <Text style={s.meta}>
        {meta.outlet}. {period ?? `${human(meta.from)} to ${human(meta.to)}`}.
      </Text>
      <Text style={[s.meta, { fontSize: 8 }]}>
        Made {stamp(meta.at)} IST for {meta.by}. Amounts in rupees.
      </Text>
      {children}
      <View style={s.foot} fixed>
        <Text>
          {meta.business ?? meta.outlet}, from {PRODUCT_NAME}
        </Text>
        <Text render={({ pageNumber, totalPages }) => `Page ${pageNumber} of ${totalPages}`} />
      </View>
    </Page>
  );
}

type Col = { head: string; width: number; num?: boolean };
/**
 * A table whose rows flow across pages. The rows are handed straight to the page rather than held in one box: react-pdf
 * can't lay out a single box a thousand rows long. The total row is ruled single over, double under.
 */
function Tbl({ cols, rows, total }: { cols: Col[]; rows: (string | number | null)[][]; total?: (string | null)[] }) {
  return (
    <>
      <View style={s.th} wrap={false}>
        {cols.map((c, j) => (
          <Text key={c.head} style={[s.cell, { width: `${c.width}%` }, c.num ? s.num : j ? s.gap : {}]}>
            {c.head}
          </Text>
        ))}
      </View>
      {rows.map((r, i) => (
        <View key={i} style={s.row} wrap={false}>
          {r.map((v, j) => (
            <Text key={j} style={[s.cell, { width: `${cols[j]!.width}%` }, cols[j]!.num ? s.num : j ? s.gap : {}]}>
              {v ?? ''}
            </Text>
          ))}
        </View>
      ))}
      {total ? (
        <View style={{ flexDirection: 'row', paddingTop: 5, fontWeight: 600 }} wrap={false}>
          {total.map((v, j) => (
            <View key={j} style={{ width: `${cols[j]!.width}%`, alignItems: cols[j]!.num ? 'flex-end' : 'flex-start' }}>
              {cols[j]!.num && v ? (
                <View style={{ borderTopWidth: 0.75, borderTopColor: INK, paddingTop: 2, alignItems: 'flex-end' }}>
                  <Text style={s.num}>{v}</Text>
                  <View style={{ height: 0.6, backgroundColor: INK, width: '100%', marginTop: 2 }} />
                  <View style={{ height: 0.6, backgroundColor: INK, width: '100%', marginTop: 1.2 }} />
                </View>
              ) : (
                <Text style={s.cell}>{v ?? ''}</Text>
              )}
            </View>
          ))}
        </View>
      ) : null}
    </>
  );
}

const Section = ({
  title,
  note,
  children,
  keep,
}: {
  title: string;
  note?: string;
  children: ReactNode;
  keep?: boolean;
}) => (
  <View style={s.section} wrap={!keep}>
    <Text style={s.h2} minPresenceAhead={40}>
      {title}
    </Text>
    {children}
    {note ? <Text style={s.note}>{note}</Text> : null}
  </View>
);

const change = (bp: number | null, points = false) =>
  bp === null
    ? 'Nothing earlier to compare'
    : bp === 0
      ? 'Same as before'
      : `${bp > 0 ? 'Up' : 'Down'} ${points ? `${(Math.abs(bp) / 100).toFixed(1)} points` : `${(Math.abs(bp) / 100).toFixed(1)}%`} on the period before`;

export async function summaryPdf(meta: ReportMeta, d: Insights) {
  const t = d.totals,
    b = d.before;
  const tiles: [string, string, string][] = [
    ['Net sales', money(t.netSales), change(d.tiles.netSales.changeBp)],
    [t.profit < 0 ? 'Loss' : 'Profit', money(t.profit), change(d.tiles.profit.changeBp)],
    [
      'Purchases to sales',
      t.purchaseToSalesBp === null ? '—' : `${(t.purchaseToSalesBp / 100).toFixed(1)}%`,
      change(
        t.purchaseToSalesBp !== null && b.purchaseToSalesBp !== null ? t.purchaseToSalesBp - b.purchaseToSalesBp : null,
        true,
      ),
    ],
    ['Spend per cover', money(t.avgSpend), change(d.tiles.avgSpend.changeBp)],
  ];
  const labels = d.growth.map((g) => g.short);
  return renderToBuffer(
    <Document
      title={`${PRODUCT_NAME} summary, ${meta.from} to ${meta.to}`}
      author={PRODUCT_NAME}
      creator={PRODUCT_NAME}
    >
      <Frame meta={meta} title="Summary">
        <View style={[s.tiles, { marginTop: 16 }]}>
          {tiles.map(([label, value, note]) => (
            <View key={label} style={s.tile}>
              <Text style={s.tileLabel}>{label}</Text>
              <Text style={s.tileValue}>{value}</Text>
              <Text style={[s.tileLabel, { marginTop: 3 }]}>{note}</Text>
            </View>
          ))}
        </View>
        <Section
          title="Net sales"
          note={`After discounts, before taxes and service charge. Compared with ${human(d.previous.from)} to ${human(d.previous.to)}.${d.periods.at(-1)?.partial ? ' The period still running is drawn lighter.' : ''}`}
          keep
        >
          <View style={s.chartBox}>
            <BarsChart
              labels={labels}
              values={d.growth.map((g) => g.netSales)}
              partial={d.growth.map((g) => g.partial)}
              colour={PDF_COLOURS[0]}
            />
          </View>
        </Section>
        <Section
          title="Profit and loss"
          note="Purchases count as a cost when they arrive, so this isn't a stock-adjusted profit."
        >
          <Tbl
            cols={[
              { head: '', width: 56 },
              { head: 'This period', width: 22, num: true },
              { head: 'The period before', width: 22, num: true },
            ]}
            rows={[
              ['Net sales', money(t.netSales), money(b.netSales)],
              ['Service charge', money(t.serviceCharge), money(b.serviceCharge)],
              ['Purchases and cost of sales', money(-t.costOfSales), money(-b.costOfSales)],
              ...Object.entries(t.heads)
                .filter(([code, n]) => n !== 0 || (b.heads[code] ?? 0) !== 0)
                .map(([code, n]) => [`   ${HEAD_NAMES[code] ?? code}`, money(-n), money(-(b.heads[code] ?? 0))]),
              ['Operating costs', money(-t.operating), money(-b.operating)],
            ]}
            total={[t.profit < 0 ? 'Loss' : 'Profit', money(t.profit), money(b.profit)]}
          />
        </Section>
        <Section
          title="Money in and out"
          note="Cash on hand and bank together. Cash banked moves money between the two, so it isn't counted."
          keep
        >
          <View style={s.chartBox}>
            <BarsChart
              labels={labels}
              values={d.flow.map((f) => f.totalIn)}
              below={d.flow.map((f) => f.totalOut)}
              partial={d.flow.map((f) => f.partial)}
              colour={PDF_COLOURS[0]}
              belowColour={PDF_COLOURS[1]}
              legend={['Money in', 'Money out']}
            />
          </View>
        </Section>
        <Section title="Cash and bank" keep>
          <View style={s.chartBox}>
            <LinesChart
              labels={labels}
              series={[
                { name: 'Bank', values: d.flow.map((f) => f.bank), colour: PDF_COLOURS[0] },
                { name: 'Cash on hand', values: d.flow.map((f) => f.cash), colour: PDF_COLOURS[2] },
              ]}
            />
          </View>
        </Section>
        <Section title="By period">
          <Tbl
            cols={[
              { head: 'Period', width: 24 },
              { head: 'Net sales', width: 16, num: true },
              { head: 'Purchases', width: 15, num: true },
              { head: 'Costs', width: 15, num: true },
              { head: 'Profit', width: 16, num: true },
              { head: 'Covers', width: 14, num: true },
            ]}
            rows={d.growth.map((g) => [
              g.label,
              money(g.netSales),
              money(g.costOfSales),
              money(g.operating),
              money(g.profit),
              g.covers === null ? '—' : g.covers.toLocaleString('en-IN'),
            ])}
            total={[
              'Total',
              money(t.netSales),
              money(t.costOfSales),
              money(t.operating),
              money(t.profit),
              t.covers === null ? '—' : t.covers.toLocaleString('en-IN'),
            ]}
          />
        </Section>
        <Section title="Cash flow by period">
          <Tbl
            cols={[
              { head: 'Period', width: 22 },
              { head: FLOW_LABEL.sales, width: 14, num: true },
              { head: FLOW_LABEL.cards, width: 12, num: true },
              { head: FLOW_LABEL.suppliers, width: 12, num: true },
              { head: 'Costs and other', width: 13, num: true },
              { head: 'Net', width: 13, num: true },
              { head: 'Bank + cash', width: 14, num: true },
            ]}
            rows={d.flow.map((f) => [
              f.label,
              money(f.in.sales),
              money(f.in.cards),
              money(-f.out.suppliers),
              money(f.in.otherIn - f.out.costs - f.out.otherOut),
              money(f.net),
              money(f.bank + f.cash),
            ])}
            total={[
              'Total',
              money(sum(d.flow, (f) => f.in.sales)),
              money(sum(d.flow, (f) => f.in.cards)),
              money(-sum(d.flow, (f) => f.out.suppliers)),
              money(sum(d.flow, (f) => f.in.otherIn - f.out.costs - f.out.otherOut)),
              money(sum(d.flow, (f) => f.net)),
              null,
            ]}
          />
        </Section>
        {d.due.length ? (
          <Section title="Due to suppliers in the next 14 days">
            <Tbl
              cols={[
                { head: 'Supplier', width: 40 },
                { head: 'Invoice', width: 20 },
                { head: 'Due', width: 20 },
                { head: 'Still owed', width: 20, num: true },
              ]}
              rows={d.due.map((x) => [
                x.supplierName,
                x.invoice_no ?? '',
                x.due_date ? human(x.due_date) : '',
                money(x.outstanding),
              ])}
              total={['Total', null, null, money(d.dueTotal)]}
            />
          </Section>
        ) : null}
      </Frame>
    </Document>,
  );
}
const sum = <T,>(xs: T[], f: (x: T) => number) => xs.reduce((t, x) => t + f(x), 0);

export async function transactionsPdf(meta: ReportMeta, rows: TransactionRow[]) {
  return renderToBuffer(
    <Document
      title={`${PRODUCT_NAME} transactions, ${meta.from} to ${meta.to}`}
      author={PRODUCT_NAME}
      creator={PRODUCT_NAME}
    >
      <Frame meta={meta} title="Every transaction" landscape>
        <View style={{ height: 14 }} />
        <Tbl
          cols={[
            { head: 'Day', width: 9 },
            { head: 'Entry', width: 5 },
            { head: 'Type', width: 11 },
            { head: 'What', width: 21 },
            { head: 'Account', width: 17 },
            { head: 'Supplier', width: 11 },
            { head: 'Debit', width: 9.5, num: true },
            { head: 'Credit', width: 9.5, num: true },
            { head: 'By', width: 7 },
          ]}
          rows={rows.map((r) => [
            human(r.day),
            String(r.entryId),
            r.type,
            r.memo + (r.note ? ` (${r.note})` : ''),
            `${r.account} ${r.accountName}`,
            r.supplier,
            r.debit ? money(r.debit) : '',
            r.credit ? money(r.credit) : '',
            r.postedBy.split(' ')[0] ?? '',
          ])}
          total={[
            'Total',
            null,
            null,
            null,
            null,
            null,
            money(sum(rows, (r) => r.debit)),
            money(sum(rows, (r) => r.credit)),
            null,
          ]}
        />
        {rows.length ? null : <Text style={[s.note, { marginTop: 10 }]}>Nothing was posted in this period.</Text>}
      </Frame>
    </Document>,
  );
}

export async function suppliersPdf(meta: ReportMeta, r: Awaited<ReturnType<typeof supplierReport>>) {
  return renderToBuffer(
    <Document title={`${PRODUCT_NAME} suppliers`} author={PRODUCT_NAME} creator={PRODUCT_NAME}>
      <Frame
        meta={meta}
        title="Suppliers"
        period={`Owed and open as of today; paid ${human(meta.from)} to ${human(meta.to)}`}
      >
        <Section title="What each supplier is owed">
          <Tbl
            cols={[
              { head: 'Supplier', width: 70 },
              { head: 'Owed', width: 30, num: true },
            ]}
            rows={r.balances.map((b) => [b.name, money(b.owed_kobo)])}
            total={['Total', money(sum(r.balances, (b) => b.owed_kobo))]}
          />
        </Section>
        <Section title="Open bills and when they are due">
          <Tbl
            cols={[
              { head: 'Supplier', width: 26 },
              { head: 'Invoice', width: 14 },
              { head: 'Received', width: 14 },
              { head: 'Due', width: 14 },
              { head: 'Bill', width: 16, num: true },
              { head: 'Still owed', width: 16, num: true },
            ]}
            rows={r.open.map((d) => [
              d.supplierName,
              d.invoice_no ?? '',
              human(d.business_date),
              d.due_date ? human(d.due_date) : 'Not set',
              money(d.amount_kobo),
              money(d.outstanding),
            ])}
            total={['Total', null, null, null, null, money(sum(r.open, (d) => d.outstanding))]}
          />
        </Section>
        <Section title="What was paid">
          <Tbl
            cols={[
              { head: 'Day', width: 16 },
              { head: 'Supplier', width: 34 },
              { head: 'For', width: 18 },
              { head: 'How', width: 12 },
              { head: 'Amount', width: 20, num: true },
            ]}
            rows={r.paid.map((p) => [
              human(p.business_date),
              p.supplier,
              p.advance ? 'Advance' : (p.invoice_no ?? ''),
              p.method === 'cash' ? 'Cash' : p.method === 'bank' ? 'Bank' : '',
              money(p.amount_kobo),
            ])}
            total={['Total', null, null, null, money(sum(r.paid, (p) => p.amount_kobo))]}
          />
        </Section>
      </Frame>
    </Document>,
  );
}

export async function trialPdf(meta: ReportMeta, tb: TrialBalance) {
  return renderToBuffer(
    <Document title={`${PRODUCT_NAME} trial balance at ${meta.to}`} author={PRODUCT_NAME} creator={PRODUCT_NAME}>
      <Frame meta={meta} title="Trial balance" period={`At the end of ${human(meta.to)}`}>
        <View style={{ marginTop: 14 }}>
          <Tbl
            cols={[
              { head: 'Account', width: 12 },
              { head: 'Name', width: 48 },
              { head: 'Debit', width: 20, num: true },
              { head: 'Credit', width: 20, num: true },
            ]}
            rows={tb.lines.map((l) => [l.code, l.name, l.debit ? money(l.debit) : '', l.credit ? money(l.credit) : ''])}
            total={['Totals', null, money(tb.debits), money(tb.credits)]}
          />
          <Text style={[s.note, { marginTop: 8 }]}>
            {tb.debits === tb.credits ? 'Debits equal credits.' : `Out of balance by ${money(tb.debits - tb.credits)}.`}
          </Text>
        </View>
      </Frame>
    </Document>,
  );
}
