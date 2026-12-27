import * as TabsPrimitive from "@radix-ui/react-tabs";
import { cn } from "@/lib/utils";

/**
 * shadcn's Tabs over Radix. What Radix buys here is the part that was missing by hand:
 * arrow keys move between tabs, Home/End jump to the ends, focus is kept on the tablist
 * while navigating, and the roles are correct without anyone remembering to write them.
 *
 * The shared capsule in base.css also serves the tray and Settings navigation.
 */
export const Tabs = TabsPrimitive.Root;

export function TabsList({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.List>) {
  return (
    <TabsPrimitive.List
      className={cn("ui-tab-list", className)}
      {...props}
    />
  );
}

export function TabsTrigger({
  className,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Trigger>) {
  return (
    <TabsPrimitive.Trigger
      className={cn("ui-tab", className)}
      {...props}
    />
  );
}

/**
 * No display override here, deliberately: Radix hides an inactive panel with the `hidden`
 * attribute, and any author `display` (including `contents`, which this file first tried)
 * outranks the UA rule for `[hidden]` and leaves every panel on screen at once.
 */
export function TabsContent({
  className,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Content>) {
  return <TabsPrimitive.Content className={cn("focus-visible:outline-none", className)} {...props} />;
}
