import { useEffect, useState } from "react";
import { useMotionValue, useSpring } from "framer-motion";

export default function AnimatedNumber({ value, decimals = 0, suffix = "" }) {
  const numericValue = Number.isFinite(Number(value)) ? Number(value) : 0;
  const motionValue = useMotionValue(0);
  const spring = useSpring(motionValue, {
    stiffness: 110,
    damping: 20,
    mass: 0.8
  });
  const [display, setDisplay] = useState(() =>
    decimals > 0 ? (0).toFixed(decimals) : "0"
  );

  useEffect(() => {
    motionValue.set(numericValue);
  }, [numericValue, motionValue]);

  useEffect(() => {
    const unsubscribe = spring.on("change", latest => {
      setDisplay(decimals > 0 ? latest.toFixed(decimals) : String(Math.round(latest)));
    });
    return () => unsubscribe();
  }, [spring, decimals]);

  return (
    <span>
      {display}
      {suffix}
    </span>
  );
}
