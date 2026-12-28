import type { SavedTableView, ViewResource } from "./utils/tableViews";

export interface UiState {
  tableViews?: Partial<Record<ViewResource, SavedTableView[]>>;
  // Legacy Pod layouts migrate when a Pod view is next edited.
  podTableViews?: SavedTableView[];
  drawerWidth?: number;
  sidebarWidth?: number;
  bottomTerminalHeight?: number;
  expandedSections?: string[];
  expandedCrdGroups?: string[];
  section?: string;
  resourceTab?: string;
  namespace?: string;
  selectedNamespaces?: string[];
  namespaceSelectionVersion?: 2;
  selectedNamespacesByClusterId?: Record<string, string[]>;
  columnWidths?: Record<string, Record<string, number>>;
  columnOrders?: Record<string, string[]>;
  hiddenColumns?: Record<string, string[]>;
  // Tables stretched to the width of the window; absent means compact.
  tableFillWidth?: Record<string, boolean>;
  // The Settings section last opened.
  settingsSection?: string;
}

const key = "kubedeck.uiState.v1";

export function readUiState(): UiState | null {
  try {
    const state = JSON.parse(window.localStorage.getItem(key) ?? "{}");
    return state && typeof state === "object" && !Array.isArray(state) ? state : null;
  } catch {
    return null;
  }
}

export function loadUiState(): UiState {
  return readUiState() ?? {};
}

export function saveUiState(next: UiState): boolean {
  // A convenience, written from effects: a full or refused localStorage must
  // not throw out of one and take the window down with it.
  try {
    window.localStorage.setItem(key, JSON.stringify(next));
    return true;
  } catch {
    return false;
  }
}
