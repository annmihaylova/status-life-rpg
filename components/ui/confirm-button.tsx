"use client";

import { useEffect, useState, type ReactNode } from "react";
import { Button } from "./primitives";

/** Кнопка с подтверждением вторым нажатием: для действий, которые легко задеть пальцем. */
export function ConfirmButton({
  children,
  confirmLabel,
  onConfirm,
  variant,
  className,
  disabled,
  skip = false,
}: {
  children: ReactNode;
  confirmLabel: ReactNode;
  onConfirm: () => void;
  variant?: "primary" | "ghost" | "outline" | "danger";
  className?: string;
  disabled?: boolean;
  /** подтверждение не нужно (терять нечего) */
  skip?: boolean;
}) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const id = window.setTimeout(() => setArmed(false), 4000);
    return () => window.clearTimeout(id);
  }, [armed]);
  return (
    <Button
      variant={armed ? "danger" : variant}
      className={className}
      disabled={disabled}
      onClick={() => {
        if (!armed && !skip) return setArmed(true);
        setArmed(false);
        onConfirm();
      }}
    >
      <span aria-live="polite">{armed ? confirmLabel : children}</span>
    </Button>
  );
}
