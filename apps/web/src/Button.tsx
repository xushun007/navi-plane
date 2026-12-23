import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentProps } from "react";

const variants = cva("button", {
  variants: { variant: { outline: "outline", ghost: "ghost", default: "primary" } },
  defaultVariants: { variant: "default" },
});
export function Button({
  variant,
  asChild,
  className,
  ...props
}: ComponentProps<"button"> & VariantProps<typeof variants> & { asChild?: boolean }) {
  const Component = asChild ? Slot : "button";
  return <Component type="button" className={variants({ variant, className })} {...props} />;
}
