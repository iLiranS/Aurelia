import React, { useEffect, useRef, useState } from "react";

export interface ScrubPillProps {
  label: string;
  /** Normalized strength in [0, 1]; 0 means disabled. */
  value: number;
  /** Strength restored on first click when turning on from 0. */
  defaultActiveValue?: number;
  onChange: (next: number, meta: { isDragging: boolean }) => void;
  className?: string;
}

const DRAG_THRESHOLD_PX = 4;

function snapPercent(raw: number): number {
  const clamped = Math.max(0, Math.min(1, raw));
  const rounded = Math.round(clamped * 100) / 100;
  return rounded < 0.02 ? 0 : rounded;
}

export const ScrubPill: React.FC<ScrubPillProps> = ({
  label,
  value,
  defaultActiveValue = 0.65,
  onChange,
  className = "",
}) => {
  const [isHovered, setIsHovered] = useState(false);
  const [isDragging, setIsDragging] = useState(false);

  const lastNonZeroRef = useRef<number>(
    value > 0.005 ? value : defaultActiveValue
  );
  const latestValRef = useRef<number>(value);
  latestValRef.current = value;

  useEffect(() => {
    if (!dragRef.current && value >= 0.05) {
      lastNonZeroRef.current = value;
    }
  }, [value]);

  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startVal: number;
    width: number;
    dragged: boolean;
  } | null>(null);

  const isActive = value > 0.005;
  const pct = Math.round(Math.max(0, Math.min(1, value)) * 100);
  const showReadout = isDragging || (isHovered && isActive);

  const handlePointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const rect = e.currentTarget.getBoundingClientRect();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startVal: value,
      width: Math.max(48, rect.width),
      dragged: false,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;

    const dx = e.clientX - drag.startX;
    if (!drag.dragged && Math.abs(dx) < DRAG_THRESHOLD_PX) return;

    if (!drag.dragged) {
      drag.dragged = true;
      setIsDragging(true);
    }

    const next = snapPercent(drag.startVal + dx / drag.width);
    if (next !== latestValRef.current) {
      latestValRef.current = next;
      onChange(next, { isDragging: true });
    }
  };

  const finishPointer = (
    e: React.PointerEvent<HTMLButtonElement>,
    cancelled: boolean
  ) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    dragRef.current = null;

    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }

    if (drag.dragged) {
      setIsDragging(false);
      if (latestValRef.current >= 0.05) {
        lastNonZeroRef.current = latestValRef.current;
      }
      // Emit final non-dragging update so debounced persistence flushes immediately
      onChange(latestValRef.current, { isDragging: false });
      return;
    }

    if (cancelled) return;

    // Clean click (below drag threshold) -> toggle off / restore last non-zero strength
    if (value > 0.005) {
      onChange(0, { isDragging: false });
    } else {
      onChange(lastNonZeroRef.current, { isDragging: false });
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      if (value > 0.005) {
        onChange(0, { isDragging: false });
      } else {
        onChange(lastNonZeroRef.current, { isDragging: false });
      }
    } else if (e.key === "ArrowRight" || e.key === "ArrowUp") {
      e.preventDefault();
      const next = snapPercent(value + 0.05);
      onChange(next === 0 ? 0.05 : next, { isDragging: false });
    } else if (e.key === "ArrowLeft" || e.key === "ArrowDown") {
      e.preventDefault();
      onChange(snapPercent(value - 0.05), { isDragging: false });
    }
  };

  return (
    <div
      className="relative"
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
    >
      {/* Floating % Readout on Active Hover or Drag */}
      <div
        className={`absolute -top-6 left-1/2 -translate-x-1/2 z-20 font-mono text-[10px] text-primary px-1.5 py-0.5 rounded-md liquid-glass-popover pointer-events-none transition-opacity duration-150 tabular-nums whitespace-nowrap ${
          showReadout ? "opacity-100" : "opacity-0"
        }`}
      >
        {pct}%
      </div>

      <button
        type="button"
        role="slider"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={(e) => finishPointer(e, false)}
        onPointerCancel={(e) => finishPointer(e, true)}
        onKeyDown={handleKeyDown}
        className={`relative w-full h-7 px-1.5 rounded-lg text-[10.5px] font-medium select-none touch-none transition-colors ${
          isActive
            ? "border border-primary/45 bg-primary/[0.08] text-zinc-100 cursor-ew-resize"
            : "liquid-glass-segment text-zinc-400 hover:text-zinc-200 cursor-pointer"
        } ${isDragging ? "ring-1 ring-primary/60" : ""} ${className}`}
      >
        {/* Clipped Fill Layer */}
        <span
          aria-hidden="true"
          className="absolute inset-0 rounded-[7px] overflow-hidden pointer-events-none"
        >
          {isActive && (
            <span
              className={`absolute inset-y-0 left-0 bg-primary/25 border-r border-primary/65 ${
                isDragging ? "" : "transition-[width] duration-150 ease-out"
              }`}
              style={{ width: `${pct}%` }}
            />
          )}
        </span>

        {/* Label */}
        <span className="relative z-10 block truncate">{label}</span>
      </button>
    </div>
  );
};
