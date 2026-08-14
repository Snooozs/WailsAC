import * as React from "react"

import { cn } from "@/lib/utils"
import styles from "./field-focus-orbit.module.css"

type TextareaProps = React.ComponentProps<"textarea"> & {
  focusOrbit?: boolean
}

function Textarea({ className, focusOrbit = true, ...props }: TextareaProps) {
  const control = (
    <textarea
      data-slot="textarea"
      className={cn(
        "flex field-sizing-content min-h-16 w-full rounded-lg border border-input bg-transparent px-2.5 py-2 text-base transition-colors outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:bg-input/50 disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 md:text-sm dark:bg-input/30 dark:disabled:bg-input/80 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40",
        styles.control,
        className
      )}
      {...props}
    />
  )

  if (!focusOrbit) {
    return control
  }

  return (
    <span data-slot="textarea-focus-frame" className={cn(styles.frame, "relative block w-full min-w-0")}>
      {control}
    </span>
  )
}

export { Textarea }
