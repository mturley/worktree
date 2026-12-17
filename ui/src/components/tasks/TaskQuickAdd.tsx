import { useImperativeHandle, useRef, useState } from "react"
import { ActionIcon, Button, Group, Select, TextInput, Tooltip } from "@mantine/core"
import type { Priority, TaskState } from "../../api/types"
import { iconOption } from "./iconOption"
import { PRIORITY_MARK, PriorityGlyph } from "./TaskPriorityMenu"
import { StateBox, TASK_STATE_LABEL } from "./TaskStateCheckbox"
import { fitOptionWidth, fitWidestWidth } from "./fitWidth"

/**
 * WebKit (Safari, the cmux browser pane) does not focus a button on click, so
 * pressing one blurs the input to the body, the row collapses, and the button
 * is gone before its click lands. Preventing mousedown's default keeps focus
 * in the input. The priority picker needs none of this: it is an input, and
 * takes focus inside the row.
 */
const keepInputFocus = (e: React.MouseEvent) => e.preventDefault()

/**
 * The states a task can be created in. Done is not one of them: a task is not
 * completed before it exists, and the server refuses it (tasks.prepareNew).
 */
const STATE_OPTIONS: { value: TaskState; label: string }[] = [
  { value: "not_started", label: TASK_STATE_LABEL.not_started },
  { value: "in_progress", label: TASK_STATE_LABEL.in_progress },
]

/**
 * Both pickers size to the option they show (fitOptionWidth), so their widths
 * change with the choice: "Low" takes far less room than "No priority", and
 * the input keeps the rest. `GLYPH_WIDTH` is pinned on both so one allowance
 * covers the two — the status box is 14px and the priority mark 22px, and
 * Mantine's own leftSection width varies with the input size.
 */
/**
 * Each glyph's own width, and the air around it. Mantine centres a
 * leftSection in its width, so the SECTION has to be the glyph plus the
 * padding — one 26px section for both would leave the 22px priority mark 2px
 * from the edge where the 14px state box gets 6px.
 */
const STATE_GLYPH = 14
const MARK_GLYPH = 22
const GLYPH_PAD = 12
const sectionWidth = (glyph: number) => glyph + GLYPH_PAD

/** A picker's sizing: `extra` carries its left section, when it has one. */
const pickerFit = (section: number) => ({ extra: 40 + section, perChar: 0.8 })
/**
 * The open list always draws the glyph column, and is sized for its widest
 * option rather than for the input: the input follows the selection, and a
 * list that resized with it (or matched a narrow input) would be cramped.
 */
const MENU_FIT = pickerFit(sectionWidth(MARK_GLYPH))

/**
 * No priority has no mark, so the closed priority Select drops its left
 * section entirely rather than holding empty space beside "No priority" — and
 * the width drops the allowance with it. The OPTIONS keep the column: there
 * PriorityGlyph renders an empty span of the mark's width, which is what
 * lines every label up.
 */
const prioritySection = (p: Priority) => (PRIORITY_MARK[p] ? sectionWidth(MARK_GLYPH) : 0)

/**
 * The quick add spells "none" out as "No priority" rather than the shared
 * PRIORITY_LABEL's bare "None": here the control carries no "Priority:" label
 * of its own, so the closed Select has to say what the word is about. The
 * band tags word it the same way.
 */
const PRIORITY_OPTIONS: { value: Priority; label: string }[] = [
  { value: "high", label: "High" },
  { value: "medium", label: "Medium" },
  { value: "low", label: "Low" },
  { value: "none", label: "No priority" },
]

/** What a host can do to the quick add from outside it (TaskList's `quickAddRef`). */
export type TaskQuickAddHandle = {
  /** Scrolls the input into view and focuses it, which opens its controls. */
  focus(): void
}

/**
 * The input at the bottom of every task list. Just the input until it is
 * focused or holds text; then a status picker, a star toggle and a priority
 * picker appear to its left and Add (and, with `onOpen`, "Add & open") to its
 * right. Enter or Add creates the task, clears the input and keeps focus for
 * the next one; "Add & open" creates it and opens its modal.
 *
 * Status is how the task starts: "In progress" creates one already started
 * (the server records created and started both). Like the star and the
 * priority, it is kept for the next task rather than reset after an add.
 *
 * While a create is in flight the controls are disabled, but the input is
 * only read-only: disabling it would drop focus, and Enter must keep it.
 */
export function TaskQuickAdd({ onAdd, onOpen, target, handleRef }: {
  /** Creates the task; resolves to it (its id is what "Add & open" opens). */
  onAdd(input: { title: string; priority: Priority; starred: boolean; state: TaskState }): Promise<{ id: number } | void>
  /**
   * Opens a task's modal. When given, "Add & open" appears beside Add: it
   * creates the task, then opens it. Enter still adds and stays.
   */
  onOpen?: (id: number) => void
  /**
   * Where a new task goes, as the list's summary words it ("this PR"). When
   * given, the placeholder and the Add buttons' tooltips name it, for a list
   * that creates somewhere other than what it shows.
   */
  target?: string
  /** Lets a host focus the input from its own UI (the panel's "+ Add task"). */
  handleRef?: React.Ref<TaskQuickAddHandle>
}) {
  const [title, setTitle] = useState("")
  const [starred, setStarred] = useState(false)
  const [state, setState] = useState<TaskState>("not_started")
  const [priority, setPriority] = useState<Priority>("none")
  const [focused, setFocused] = useState(false)
  const [busy, setBusy] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const expanded = focused || title !== ""

  useImperativeHandle(handleRef, () => ({
    focus() {
      const el = inputRef.current
      if (!el) return
      // Scroll first, then focus without the browser's own scroll: an
      // expanded panel can leave the input well below the fold, and one jump
      // reads better than two. scrollIntoView is missing in jsdom.
      el.scrollIntoView?.({ block: "nearest" })
      el.focus({ preventScroll: true })
    },
  }), [])

  const submit = async (andOpen = false) => {
    const t = title.trim()
    if (!t || busy) return
    setBusy(true)
    let opened = false
    try {
      const created = await onAdd({ title: t, priority, starred, state })
      setTitle("")
      if (andOpen && onOpen && created) {
        onOpen(created.id)
        opened = true
      }
    } catch {
      // Left in the input to retry; the list reports the error.
    } finally {
      setBusy(false)
      // The modal takes focus when it opens; pulling it back here would
      // fight its focus trap.
      if (!opened) inputRef.current?.focus()
    }
  }

  return (
    <Group
      gap={6}
      wrap="nowrap"
      onFocus={() => setFocused(true)}
      onBlur={(e) => {
        // Focus moving to the star or the picker keeps the controls open.
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocused(false)
      }}
    >
      {expanded && (
        <>
          <Select
            size="xs"
            classNames={{ root: "task-fit-select" }}
            style={{
              "--fit-width": fitOptionWidth(STATE_OPTIONS, state, pickerFit(sectionWidth(STATE_GLYPH))),
            } as React.CSSProperties}
            leftSectionWidth={sectionWidth(STATE_GLYPH)}
            aria-label="New task status"
            data={STATE_OPTIONS}
            value={state}
            allowDeselect={false}
            disabled={busy}
            leftSection={<StateBox state={state} size={STATE_GLYPH} priority={priority} />}
            renderOption={({ option: o }) => iconOption(<StateBox state={o.value as TaskState} size={STATE_GLYPH} priority={priority} />, o.label)}
            comboboxProps={{ withinPortal: false, position: "bottom-start", width: fitWidestWidth(STATE_OPTIONS, MENU_FIT) }}
            onChange={(v) => v && setState(v as TaskState)}
          />
          <ActionIcon
            variant="transparent"
            size="sm"
            // A fixed name: aria-pressed alone says whether it is on.
            aria-label="Star new task"
            aria-pressed={starred}
            disabled={busy}
            onMouseDown={keepInputFocus}
            onClick={() => setStarred((s) => !s)}
            style={{ color: starred ? "var(--task-accent)" : "var(--mantine-color-dark-3)", flex: "none" }}
          >
            {starred ? "★" : "☆"}
          </ActionIcon>
          <Select
            size="xs"
            classNames={{ root: "task-fit-select" }}
            style={{
              "--fit-width": fitOptionWidth(PRIORITY_OPTIONS, priority, pickerFit(prioritySection(priority))),
            } as React.CSSProperties}
            leftSectionWidth={prioritySection(priority) || undefined}
            aria-label="New task priority"
            data={PRIORITY_OPTIONS}
            value={priority}
            allowDeselect={false}
            disabled={busy}
            leftSection={PRIORITY_MARK[priority] ? <PriorityGlyph priority={priority} /> : undefined}
            renderOption={({ option: o }) => iconOption(<PriorityGlyph priority={o.value as Priority} />, o.label)}
            // In place, so picking an option never moves focus out of this group.
            comboboxProps={{ withinPortal: false, position: "bottom-start", width: fitWidestWidth(PRIORITY_OPTIONS, MENU_FIT) }}
            onChange={(v) => v && setPriority(v as Priority)}
          />
        </>
      )}
      <TextInput
        ref={inputRef}
        size="xs"
        style={{ flex: 1 }}
        aria-label="New task"
        placeholder={target ? `Add a task to ${target}…` : "Add a task…"}
        value={title}
        readOnly={busy}
        aria-busy={busy}
        onChange={(e) => setTitle(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing) {
            e.preventDefault()
            void submit()
          }
        }}
      />
      {expanded && (
        <Tooltip label={`Add to ${target}`} disabled={!target}>
          <Button size="xs" variant="light" disabled={busy || title.trim() === ""} loading={busy} onMouseDown={keepInputFocus} onClick={() => void submit()}>
            Add
          </Button>
        </Tooltip>
      )}
      {expanded && onOpen && (
        <Tooltip label={`Add to ${target} and open it`} disabled={!target}>
          <Button
            size="xs"
            variant="subtle"
            style={{ flex: "none" }}
            disabled={busy || title.trim() === ""}
            onMouseDown={keepInputFocus}
            onClick={() => void submit(true)}
          >
            Add &amp; open
          </Button>
        </Tooltip>
      )}
    </Group>
  )
}
