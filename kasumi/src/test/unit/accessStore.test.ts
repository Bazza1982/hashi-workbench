import { describe, it, expect, beforeEach } from 'vitest'
import { useAccessStore } from '../../platform/access-control/useAccessStore'

// PIT F59: access modes previously downgraded capabilities that cannot affect
// stored data (freeze panes, hidden columns, read-only export). Those stay
// available in every mode; data-mutating capabilities remain role-gated.
describe('access mode capabilities', () => {
  beforeEach(() => {
    useAccessStore.getState().setMode('analyst')
  })

  it('data-entry keeps view preferences and read-only export available', () => {
    useAccessStore.getState().setMode('data-entry')
    const state = useAccessStore.getState()
    expect(state.canExport).toBe(true)
    expect(state.canFreezePanes).toBe(true)
    expect(state.canManageHiddenColumns).toBe(true)
  })

  it('data-entry still gates data mutation', () => {
    useAccessStore.getState().setMode('data-entry')
    const state = useAccessStore.getState()
    expect(state.canImport).toBe(false)
    expect(state.canModifySchema).toBe(false)
    expect(state.canDeleteRows).toBe(false)
  })

  it('admin keeps every capability', () => {
    useAccessStore.getState().setMode('admin')
    const state = useAccessStore.getState()
    expect(state.canExport).toBe(true)
    expect(state.canImport).toBe(true)
    expect(state.canModifySchema).toBe(true)
    expect(state.canDeleteRows).toBe(true)
  })
})
