import React from "react";
import { cn } from "@/lib/utils";

/**
 * Input component with shadcn/ui styling.
 * @param {Object} props - Component props
 * @param {string} [props.type='text'] - Input type
 * @param {string} [props.className] - Additional CSS classes
 * @param {Object} props.ref - React ref
 * @param {import('react').InputHTMLAttributes<HTMLInputElement>} props.otherProps - Additional props
 */
const Input = React.forwardRef(({ className, type, ...props }, ref) => {
  return (
    <input
      type={type}
      ref={ref}
      className={cn(
        "flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background file:border-0 file:bg-transparent file:text-sm file:font-medium placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50",
        className
      )}
      {...props}
    />
  );
});

Input.displayName = "Input";

module.exports = Input;
module.exports.default = Input;
module.exports.Input = Input;
