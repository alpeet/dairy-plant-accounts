import { useEffect, useMemo, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { money, num, compact, shortBSDate } from '../format';

const PERIODS = [7, 30, 90];
const HEIGHT = 250;
const PAD = { top: 16, right: 44, bottom: 30, left: 48 };

function niceCeil(value) {
    const v = Math.max(1, value);
    const mag = Math.pow(10, Math.floor(Math.log10(v)));
    const step = mag / 2;
    return Math.ceil(v / step) * step;
}

/**
 * Milk intake trend: daily litres (bars) and litres-weighted FAT % (line).
 * Both series come from analytics.daily in the dashboard operations module;
 * this component only draws them.
 */
export default function MilkTrendChart({ daily }) {
    const reduce = useReducedMotion();
    const [period, setPeriod] = useState(90);
    const [width, setWidth] = useState(820);
    const [hover, setHover] = useState(null);
    const wrapRef = useRef(null);

    useEffect(() => {
        const el = wrapRef.current;
        if (!el || typeof ResizeObserver === 'undefined') return undefined;
        const ro = new ResizeObserver((entries) => {
            const w = entries[0] && entries[0].contentRect ? entries[0].contentRect.width : 0;
            if (w > 0) setWidth(Math.round(w));
        });
        ro.observe(el);
        return () => ro.disconnect();
    }, []);

    const points = useMemo(() => (daily || []).slice(-period), [daily, period]);
    const hasMilk = points.some((p) => (p.milk_liters || 0) > 0 || p.milk_fat != null);

    const totals = useMemo(() => {
        let liters = 0;
        let fatWeighted = 0;
        let fatLiters = 0;
        for (const p of points) {
            const l = Number(p.milk_liters) || 0;
            liters += l;
            if (p.milk_fat != null) {
                fatWeighted += Number(p.milk_fat) * l;
                fatLiters += l;
            }
        }
        return {
            liters,
            fat: fatLiters > 0 ? fatWeighted / fatLiters : null
        };
    }, [points]);

    const maxLiters = niceCeil(Math.max(1, ...points.map((p) => Number(p.milk_liters) || 0)));
    const maxFatRaw = Math.max(1, ...points.map((p) => (p.milk_fat != null ? Number(p.milk_fat) : 0)));
    const maxFat = Math.ceil(maxFatRaw + 1);
    const plotW = Math.max(40, width - PAD.left - PAD.right);
    const plotH = HEIGHT - PAD.top - PAD.bottom;
    const step = points.length > 1 ? plotW / (points.length - 1) : 0;
    const barW = Math.max(2, Math.min(18, step * 0.55));
    const baseY = PAD.top + plotH;
    const x = (i) => PAD.left + i * step;
    const yLiters = (v) => PAD.top + (1 - (Number(v) || 0) / maxLiters) * plotH;
    const yFat = (v) => PAD.top + (1 - (Number(v) || 0) / maxFat) * plotH;

    const fatLine = points
        .map((p, i) => (p.milk_fat == null ? null : `${x(i).toFixed(1)},${yFat(p.milk_fat).toFixed(1)}`))
        .filter(Boolean)
        .map((pt, i) => `${i === 0 ? 'M' : 'L'}${pt}`)
        .join(' ');

    const gridValues = [0, 0.25, 0.5, 0.75, 1].map((f) => maxLiters * f);
    const labelEvery = Math.max(1, Math.ceil(points.length / 7));

    const onMove = (event) => {
        if (!points.length) return;
        const rect = event.currentTarget.getBoundingClientRect();
        const offset = event.clientX - rect.left;
        const index = Math.min(points.length - 1, Math.max(0, Math.round((offset - PAD.left) / (step || 1))));
        setHover(index);
    };

    const active = hover !== null ? points[hover] : null;

    return (
        <section className="panel chart-panel">
            <header className="panel-head">
                <div>
                    <h2 className="panel-title">Milk intake trend</h2>
                    <p className="panel-sub">Daily litres and litres-weighted FAT %, by Bikram Sambat date</p>
                </div>
                <div className="seg" role="tablist" aria-label="Milk chart period">
                    {PERIODS.map((p) => (
                        <button
                            key={p}
                            type="button"
                            role="tab"
                            aria-selected={period === p}
                            className={`seg-btn ${period === p ? 'is-on' : ''}`}
                            onClick={() => { setPeriod(p); setHover(null); }}
                        >
                            {period === p && (
                                <motion.span
                                    layoutId="milk-chart-period-pill"
                                    className="seg-pill"
                                    transition={reduce ? { duration: 0 } : { type: 'spring', stiffness: 420, damping: 34 }}
                                />
                            )}
                            <span className="seg-label">{p}D</span>
                        </button>
                    ))}
                </div>
            </header>

            <div className="chart-legend">
                <span className="legend-item"><i className="dot dot-milk" /> Milk <b>{num(totals.liters, 1)} L</b></span>
                <span className="legend-item"><i className="dot dot-fat" /> FAT % <b>{totals.fat != null ? `${num(totals.fat, 2)}%` : '—'}</b></span>
                <span className="legend-note">Average FAT is weighted by litres.</span>
            </div>

            <div className="chart-wrap" ref={wrapRef} onMouseLeave={() => setHover(null)}>
                {!hasMilk ? (
                    <p className="panel-empty">No milk collected in this period.</p>
                ) : (
                    <motion.svg
                        key={period}
                        width={width}
                        height={HEIGHT}
                        role="img"
                        aria-label={`Milk intake for the last ${period} days`}
                        onMouseMove={onMove}
                        initial={reduce ? false : { opacity: 0 }}
                        animate={{ opacity: 1 }}
                        transition={{ duration: reduce ? 0 : 0.3 }}
                    >
                        {gridValues.map((v) => (
                            <g key={v}>
                                <line
                                    x1={PAD.left} x2={width - PAD.right}
                                    y1={yLiters(v)} y2={yLiters(v)}
                                    className="chart-grid"
                                />
                                <text x={PAD.left - 8} y={yLiters(v) + 4} className="chart-axis" textAnchor="end">
                                    {compact(v)}
                                </text>
                                <text x={width - PAD.right + 8} y={yLiters(v) + 4} className="chart-axis" textAnchor="start">
                                    {((v / maxLiters) * maxFat).toFixed(0)}%
                                </text>
                            </g>
                        ))}

                        {points.map((p, i) => {
                            const v = Number(p.milk_liters) || 0;
                            const h = Math.max(0, baseY - yLiters(v));
                            return (
                                <motion.rect
                                    key={`bar-${p.date}`}
                                    x={x(i) - barW / 2}
                                    width={barW}
                                    rx={Math.min(3, barW / 2)}
                                    className={`chart-bar ${hover === i ? 'is-on' : ''}`}
                                    initial={reduce ? false : { height: 0, y: baseY }}
                                    animate={{ height: h, y: baseY - h }}
                                    transition={{
                                        duration: reduce ? 0 : 0.45,
                                        ease: 'easeOut',
                                        delay: reduce ? 0 : Math.min(i * 0.008, 0.3)
                                    }}
                                />
                            );
                        })}

                        {fatLine && (
                            <motion.path
                                d={fatLine}
                                className="chart-line chart-line-fat"
                                fill="none"
                                initial={reduce ? false : { pathLength: 0 }}
                                animate={{ pathLength: 1 }}
                                transition={{ duration: reduce ? 0 : 0.8, ease: 'easeOut' }}
                            />
                        )}

                        {points.map((p, i) => (
                            (i % labelEvery === 0 || i === points.length - 1) ? (
                                <text key={`lbl-${p.date}`} x={x(i)} y={HEIGHT - 8} className="chart-axis" textAnchor="middle">
                                    {shortBSDate(p.date)}
                                </text>
                            ) : null
                        ))}

                        {active && hover !== null && (
                            <g pointerEvents="none">
                                <line
                                    x1={x(hover)} x2={x(hover)}
                                    y1={PAD.top} y2={baseY}
                                    className="chart-guide"
                                />
                                {active.milk_fat != null && (
                                    <circle cx={x(hover)} cy={yFat(active.milk_fat)} r="4" className="chart-dot-fat" />
                                )}
                            </g>
                        )}
                    </motion.svg>
                )}

                {active && hover !== null && (
                    <div
                        className="chart-tip"
                        style={{ left: Math.min(Math.max(x(hover), 90), Math.max(90, width - 90)) }}
                    >
                        <div className="chart-tip-date">{active.date}</div>
                        <div className="chart-tip-row"><i className="dot dot-milk" /> Milk <b>{num(active.milk_liters, 1)} L</b></div>
                        <div className="chart-tip-row"><i className="dot dot-fat" /> FAT % <b>{active.milk_fat != null ? `${num(active.milk_fat, 2)}%` : '—'}</b></div>
                    </div>
                )}
            </div>
        </section>
    );
}
