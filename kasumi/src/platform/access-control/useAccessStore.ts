import { create } from 'zustand'
import type { AccessMode } from '../types'

interface AccessState {
  mode: AccessMode
  setMode: (mode: AccessMode) => void
  // Base capabilities — shells may add more
  canEdit: boolean
  canAddRows: boolean
  canDeleteRows: boolean
  canImport: boolean
  canExport: boolean
  canModifySchema: boolean
  canManageHiddenColumns: boolean
  canFreezePanes: boolean
}

// Capabilities gate data mutation only. View preferences (freeze panes, hidden
// columns) and read-only export do not change stored data, so they must not be
// downgraded per access mode; import, schema changes and row deletion remain
// role-gated because they do mutate the working data.
const CAPABILITIES: Record<AccessMode, Omit<AccessState, 'mode' | 'setMode'>> = {
  'data-entry': {
    canEdit: true,
    canAddRows: true,
    canDeleteRows: false,
    canImport: false,
    canExport: true,
    canModifySchema: false,
    canManageHiddenColumns: true,
    canFreezePanes: true,
  },
  'analyst': {
    canEdit: true,
    canAddRows: true,
    canDeleteRows: true,
    canImport: true,
    canExport: true,
    canModifySchema: false,
    canManageHiddenColumns: true,
    canFreezePanes: true,
  },
  'admin': {
    canEdit: true,
    canAddRows: true,
    canDeleteRows: true,
    canImport: true,
    canExport: true,
    canModifySchema: true,
    canManageHiddenColumns: true,
    canFreezePanes: true,
  },
}

const savedMode = (typeof localStorage !== 'undefined'
  ? localStorage.getItem('kasumi_access_mode')
  : null) as AccessMode | null

const initialMode: AccessMode = savedMode && ['data-entry', 'analyst', 'admin'].includes(savedMode)
  ? savedMode
  : 'analyst'

export const useAccessStore = create<AccessState>((set) => ({
  mode: initialMode,
  ...CAPABILITIES[initialMode],
  setMode: (mode: AccessMode) => {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('kasumi_access_mode', mode)
    }
    set({ mode, ...CAPABILITIES[mode] })
  },
}))
