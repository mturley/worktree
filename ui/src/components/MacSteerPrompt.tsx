import { Button, Group, Modal, Stack, Text } from "@mantine/core"
import { PROMPT_ATTR } from "./CmuxFollower"
import type { SteerPending } from "../hooks/useMacNavigateHook"

/**
 * Asks before a steer from the macOS app discards what this page holds.
 * Mirrors CmuxFollower's prompt, minus its side effect: staying does not
 * touch the follow-cmux setting, and the declined steer is simply dropped.
 */
export function MacSteerPrompt({
  pending,
  onGo,
  onStay,
}: {
  pending: SteerPending | null
  onGo: () => void
  onStay: () => void
}) {
  return (
    <Modal
      opened={pending !== null}
      onClose={() => {}}
      title={pending?.reason === "modal" ? "A modal is open" : "Unsaved changes"}
      centered
      withCloseButton={false}
      closeOnClickOutside={false}
      closeOnEscape={false}
      zIndex={1000}
      {...{ [PROMPT_ATTR]: true }}
    >
      <Stack gap="md">
        <Text size="sm">
          {pending?.reason === "modal"
            ? "The menu bar app asked to open another page, but a modal is open here, so this window stayed put."
            : "The menu bar app asked to open another page, but this one has unsaved changes. Going there will discard them."}
        </Text>
        <Group justify="flex-end" gap="xs">
          <Button variant="default" onClick={onStay}>Stay here</Button>
          <Button color="red" onClick={onGo}>Go anyway</Button>
        </Group>
      </Stack>
    </Modal>
  )
}
