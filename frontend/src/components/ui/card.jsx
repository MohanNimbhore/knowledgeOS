import React from "react";
import { cn } from "@/lib/utils";

/**
 * Card component.
 * @param {Object} props - Component props
 * @param {string} [props.className] - Additional CSS classes
 * @param {Object} props.ref - React ref
 * @param {import('react').HTMLAttributes<HTMLDivElement>} props.otherProps - Additional props
 */
const Card = React.forwardRef(({ className, ...props }, ref) => (
  <div
    ref={ref}
    className={cn(
      "rounded-xl border border-border bg-card text-card-foreground shadow",
      className
    )}
    {...props}
  />
));

Card.displayName = "Card";

/**
 * CardHeader component.
 * @param {Object} props - Component props
 * @param {string} [props.className] - Additional CSS classes
 * @param {Object} props.ref - React ref
 * @param {import('react').HTMLAttributes<HTMLDivElement>} props.otherProps - Additional props
 */
const CardHeader = React.forwardRef(({ className, ...props }, ref) => (
  <div ref={ref} className={cn("flex flex-col space-y-1.5 p-6", className)} {...props} />
));

CardHeader.displayName = "CardHeader";

/**
 * CardTitle component.
 * @param {Object} props - Component props
 * @param {string} [props.className] - Additional CSS classes
 * @param {Object} props.ref - React ref
 * @param {import('react').HTMLAttributes<HTMLHeadingElement>} props.otherProps - Additional props
 */
const CardTitle = React.forwardRef(({ className, ...props }, ref) => (
  <h3
    ref={ref}
    className={cn("text-2xl font-semibold leading-none tracking-tight", className)}
    {...props}
  />
));

CardTitle.displayName = "CardTitle";

/**
 * CardContent component.
 * @param {Object} props - Component props
 * @param {string} [props.className] - Additional CSS classes
 * @param {Object} props.ref - React ref
 * @param {import('react').HTMLAttributes<HTMLDivElement>} props.otherProps - Additional props
 */
const CardContent = React.forwardRef(({ className, ...props }, ref) => (
  <div ref={ref} className={cn("p-6 pt-0", className)} {...props} />
));

CardContent.displayName = "CardContent";

/**
 * CardDescription component.
 * @param {Object} props - Component props
 * @param {string} [props.className] - Additional CSS classes
 * @param {Object} props.ref - React ref
 * @param {import('react').HTMLAttributes<HTMLParagraphElement>} props.otherProps - Additional props
 */
const CardDescription = React.forwardRef(({ className, ...props }, ref) => (
  <p ref={ref} className={cn("text-sm text-muted-foreground", className)} {...props} />
));

CardDescription.displayName = "CardDescription";

/**
 * CardFooter component.
 * @param {Object} props - Component props
 * @param {string} [props.className] - Additional CSS classes
 * @param {Object} props.ref - React ref
 * @param {import('react').HTMLAttributes<HTMLDivElement>} props.otherProps - Additional props
 */
const CardFooter = React.forwardRef(({ className, ...props }, ref) => (
  <div ref={ref} className={cn("mt-6 p-6 pt-0", className)} {...props} />
));

CardFooter.displayName = "CardFooter";

export { Card, CardHeader, CardTitle, CardContent, CardDescription, CardFooter };
export default { Card, CardHeader, CardTitle, CardContent, CardDescription, CardFooter };
