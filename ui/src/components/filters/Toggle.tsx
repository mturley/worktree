import { Button } from "@mantine/core"

/** A compact on/off button, styled as the Activity source toggles are. */
export function Toggle({ active, onClick, children, icon }: {
  active: boolean
  onClick: () => void
  children: React.ReactNode
  icon?: React.ReactNode
}) {
  return (
    <Button
      size="compact-xs"
      variant={active ? "light" : "subtle"}
      color={active ? undefined : "gray"}
      aria-pressed={active}
      leftSection={icon}
      onClick={onClick}
    >
      {children}
    </Button>
  )
}
