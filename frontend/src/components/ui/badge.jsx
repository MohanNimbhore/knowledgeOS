import React from "react";
import { cn } from "@/lib/utils";

/**
 * Badge component with shadcn/ui styling.
 * @param {Object} props - Component props
 * @param {string} [props.variant='default'] - Badge variant
 * @param {string} [props.className] - Additional CSS classes
 * @param {Object} props.ref - React ref
 * @param {import('react').HTMLAttributes<HTMLDivElement>} props.otherProps - Additional props
 */
const Badge = React.forwardRef(
  ({ className, variant = "default", ...props }, ref) => {
    const variants = {
      default: "bg-primary text-primary-foreground",
      secondary: "bg-secondary text-secondary-foreground",
      destructive: "bg-destructive text-destructive-foreground",
      outline: "border border-input",
    };

    return (
      <div
        ref={ref}
        className={cn(
          "inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold leading-none",
          variants[variant],
          className
        )}
        {...props}
      />
    );
  }
);

Badge.displayName = "Badge";

module.exports = Badge;
module.exports.default = Badge;
