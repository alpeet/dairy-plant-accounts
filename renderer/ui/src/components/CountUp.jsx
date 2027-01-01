import { useEffect, useState } from 'react';
import { animate, useReducedMotion } from 'motion/react';

/**
 * Animated number. Counts from 0 to the value once per data load with Motion.
 * Respects prefers-reduced-motion: the final value is shown at once.
 */
export default function CountUp({ value, format, duration = 0.55, as: Tag = 'span', className }) {
    const reduce = useReducedMotion();
    const target = Number(value);
    const isNumber = value !== null && value !== undefined && value !== '' && Number.isFinite(target);
    const [shown, setShown] = useState(reduce || !isNumber ? target : 0);

    useEffect(() => {
        if (reduce || !isNumber) {
            setShown(target);
            return undefined;
        }
        const controls = animate(0, target, {
            duration,
            ease: 'easeOut',
            onUpdate: (v) => setShown(v)
        });
        return () => controls.stop();
    }, [value, target, reduce, isNumber, duration]);

    const display = isNumber ? shown : value;
    return <Tag className={className}>{format ? format(display) : Math.round(Number(display) || 0)}</Tag>;
}
