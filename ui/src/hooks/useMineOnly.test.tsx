import { act, renderHook } from "@testing-library/react"
import { describe, expect, it } from "vitest"
import { useMineOnly } from "./useMineOnly"

describe("useMineOnly", () => {
  it("is one value for every feed, kept while pages come and go", () => {
    const a = renderHook(() => useMineOnly())
    const b = renderHook(() => useMineOnly())
    expect(a.result.current[0]).toBe(false)
    act(() => a.result.current[1](true))
    expect(b.result.current[0]).toBe(true)
    a.unmount()
    b.unmount()
    expect(renderHook(() => useMineOnly()).result.current[0]).toBe(true)
  })

  it("is not remembered by the browser", () => {
    const { result } = renderHook(() => useMineOnly())
    const before = window.localStorage.length
    act(() => result.current[1](true))
    expect(window.localStorage.length).toBe(before)
  })
})
