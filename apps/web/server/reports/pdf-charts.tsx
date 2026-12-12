import { G, Line, Path, Rect, Svg, Text as SvgText } from '@react-pdf/renderer';
import { compactRupees } from '@kanjo/core';

// The PDF's charts, drawn with react-pdf's own shapes: the same figures and colours as the screen, one axis each,
// a quiet grid, the scale's top and zero labelled, the first and last periods named.

export const PDF_COLOURS = ['#178a5c', '#2a78d6', '#eda100', '#e87ba4', '#6250d6'] as const; // as on screen, in order
const W = 495,
  H = 150,
  LEFT = 46,
  BOTTOM = 18,
  TOP = 8;
const MUTED = '#5c5f66',
  GRID = '#e4e4e7';

const compact = (kobo: number) => compactRupees(kobo);

function Frame({
  max,
  min,
  labels,
  children,
  legend,
}: {
  max: number;
  min: number;
  labels: string[];
  children: React.ReactNode;
  legend?: { name: string; colour: string }[];
}) {
  const y = (v: number) => TOP + (H - TOP - BOTTOM) * (1 - (v - min) / (max - min || 1));
  const ticks = [max, (max + min) / 2, min].filter((v, i, a) => a.indexOf(v) === i);
  const step = Math.max(1, Math.ceil(labels.length / 6));
  const x = (i: number) => LEFT + ((W - LEFT) / labels.length) * (i + 0.5);
  return (
    <Svg width={W} height={H + (legend ? 14 : 0)} viewBox={`0 0 ${W} ${H + (legend ? 14 : 0)}`}>
      {ticks.map((v) => (
        <G key={v}>
          <Line
            x1={LEFT}
            x2={W}
            y1={y(v)}
            y2={y(v)}
            stroke={v === 0 ? '#b4b6bd' : GRID}
            strokeWidth={0.6}
            strokeDasharray={v === 0 ? undefined : '2 2'}
          />
          <SvgText
            x={LEFT - 6}
            y={y(v) + 2.5}
            style={{ fontSize: 6.5, fontFamily: 'Inter' }}
            fill={MUTED}
            textAnchor="end"
          >
            {compact(v)}
          </SvgText>
        </G>
      ))}
      {labels.map((l, i) =>
        i % step === 0 || i === labels.length - 1 ? (
          <SvgText
            key={i}
            x={x(i)}
            y={H - 4}
            style={{ fontSize: 6.5, fontFamily: 'Inter' }}
            fill={MUTED}
            textAnchor="middle"
          >
            {l}
          </SvgText>
        ) : null,
      )}
      {children}
      {legend
        ? legend.map((l, i) => (
            <G key={l.name}>
              <Rect x={LEFT + i * 90} y={H + 4} width={7} height={7} rx={1.5} fill={l.colour} />
              <SvgText x={LEFT + i * 90 + 11} y={H + 10} style={{ fontSize: 7, fontFamily: 'Inter' }} fill={MUTED}>
                {l.name}
              </SvgText>
            </G>
          ))
        : null}
    </Svg>
  );
}

/** Bars per period; with `below`, a second set drawn downward from zero (money out under money in). A period still running is lighter. */
export function BarsChart({
  labels,
  values,
  below,
  partial,
  colour,
  belowColour,
  legend,
}: {
  labels: string[];
  values: number[];
  below?: number[];
  partial?: boolean[];
  colour: string;
  belowColour?: string;
  legend?: [string, string];
}) {
  const max = Math.max(0, ...values),
    min = below ? -Math.max(0, ...below) : Math.min(0, ...values);
  const y = (v: number) => TOP + (H - TOP - BOTTOM) * (1 - (v - min) / (max - min || 1));
  const band = (W - LEFT) / Math.max(1, labels.length),
    bw = Math.min(22, band * 0.6);
  const x = (i: number) => LEFT + band * i + (band - bw) / 2;
  return (
    <Frame
      max={max}
      min={min}
      labels={labels}
      legend={
        legend && belowColour
          ? [
              { name: legend[0], colour },
              { name: legend[1], colour: belowColour },
            ]
          : undefined
      }
    >
      {values.map((v, i) =>
        v === 0 ? null : (
          <Rect
            key={`a${i}`}
            x={x(i)}
            y={Math.min(y(v), y(0))}
            width={bw}
            height={Math.max(0.5, Math.abs(y(v) - y(0)))}
            rx={1.5}
            fill={v < 0 && !below ? PDF_COLOURS[1] : colour}
            fillOpacity={partial?.[i] ? 0.45 : 1}
          />
        ),
      )}
      {below?.map((v, i) =>
        v === 0 ? null : (
          <Rect
            key={`b${i}`}
            x={x(i)}
            y={y(0)}
            width={bw}
            height={Math.max(0.5, y(-v) - y(0))}
            rx={1.5}
            fill={belowColour ?? PDF_COLOURS[1]}
            fillOpacity={partial?.[i] ? 0.45 : 1}
          />
        ),
      )}
    </Frame>
  );
}

/** Lines per series over the same periods. */
export function LinesChart({
  labels,
  series,
}: {
  labels: string[];
  series: { name: string; values: number[]; colour: string }[];
}) {
  const all = series.flatMap((s) => s.values);
  const max = Math.max(0, ...all),
    min = Math.min(0, ...all);
  const y = (v: number) => TOP + (H - TOP - BOTTOM) * (1 - (v - min) / (max - min || 1));
  const x = (i: number) => LEFT + ((W - LEFT) / Math.max(1, labels.length)) * (i + 0.5);
  return (
    <Frame max={max} min={min} labels={labels} legend={series.map((s) => ({ name: s.name, colour: s.colour }))}>
      {series.map((s) => (
        <Path
          key={s.name}
          d={s.values.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join(' ')}
          stroke={s.colour}
          strokeWidth={1.5}
          fill="none"
        />
      ))}
    </Frame>
  );
}
