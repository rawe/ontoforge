import { lazy, Suspense, type ReactNode } from 'react'
import { createBrowserRouter, Navigate } from 'react-router-dom'
import { StudioLayout } from '@/components/layout/StudioLayout'
import { WorkbenchLayout } from '@/components/layout/WorkbenchLayout'
import { RouteFallback } from '@/components/RouteFallback'
import { StartPage } from '@/pages/StartPage'
import { EntityDetailPage } from '@/pages/workbench/EntityDetailPage'
import { HomePage } from '@/pages/workbench/HomePage'
import { TypeTablePage } from '@/pages/workbench/TypeTablePage'

// Heavy routes are code-split: React Flow, CodeMirror, and react-markdown load
// only when their route is visited. Home / tables / entity detail stay eager.
const ExplorePage = lazy(() =>
  import('@/pages/workbench/ExplorePage').then((m) => ({ default: m.ExplorePage })),
)
const QueryPage = lazy(() =>
  import('@/pages/workbench/QueryPage').then((m) => ({ default: m.QueryPage })),
)
const AdvancedSearchPage = lazy(() =>
  import('@/pages/workbench/AdvancedSearchPage').then((m) => ({ default: m.AdvancedSearchPage })),
)
const AiPage = lazy(() =>
  import('@/pages/workbench/AiPage').then((m) => ({ default: m.AiPage })),
)
const RulesetsPage = lazy(() =>
  import('@/pages/workbench/RulesetsPage').then((m) => ({ default: m.RulesetsPage })),
)
const ChangesetsPage = lazy(() =>
  import('@/pages/workbench/ChangesetsPage').then((m) => ({ default: m.ChangesetsPage })),
)
const ChangesetDetailPage = lazy(() =>
  import('@/pages/workbench/ChangesetDetailPage').then((m) => ({ default: m.ChangesetDetailPage })),
)
const AppDataPage = lazy(() =>
  import('@/pages/workbench/AppDataPage').then((m) => ({ default: m.AppDataPage })),
)
const JournalPage = lazy(() =>
  import('@/pages/workbench/JournalPage').then((m) => ({ default: m.JournalPage })),
)
const SchemaPage = lazy(() =>
  import('@/pages/studio/SchemaPage').then((m) => ({ default: m.SchemaPage })),
)
const EntityTypePage = lazy(() =>
  import('@/pages/studio/EntityTypePage').then((m) => ({ default: m.EntityTypePage })),
)
const RelationTypePage = lazy(() =>
  import('@/pages/studio/RelationTypePage').then((m) => ({ default: m.RelationTypePage })),
)
const LensesPage = lazy(() =>
  import('@/pages/studio/LensesPage').then((m) => ({ default: m.LensesPage })),
)
const LensDetailPage = lazy(() =>
  import('@/pages/studio/LensDetailPage').then((m) => ({
    default: m.LensDetailPage,
  })),
)
const SearchPage = lazy(() =>
  import('@/pages/studio/SearchPage').then((m) => ({ default: m.SearchPage })),
)
const SearchIndexPage = lazy(() =>
  import('@/pages/studio/SearchIndexPage').then((m) => ({ default: m.SearchIndexPage })),
)
const TransferPage = lazy(() =>
  import('@/pages/studio/TransferPage').then((m) => ({ default: m.TransferPage })),
)
const SettingsPage = lazy(() =>
  import('@/pages/studio/SettingsPage').then((m) => ({ default: m.SettingsPage })),
)
const UsersPage = lazy(() =>
  import('@/pages/admin/UsersPage').then((m) => ({ default: m.UsersPage })),
)
const AccessPage = lazy(() =>
  import('@/pages/studio/AccessPage').then((m) => ({ default: m.AccessPage })),
)

const suspended = (node: ReactNode) => (
  <Suspense fallback={<RouteFallback />}>{node}</Suspense>
)

// URLs are ontology-first, mirroring REST: `/o/:ontologyKey/studio/...`
// for modeling, `/o/:ontologyKey/w/:lensKey/...` for the workbench. The
// URL is the only source of truth for both keys.
export const router = createBrowserRouter([
  { path: '/', element: <StartPage /> },
  { path: '/admin/users', element: suspended(<UsersPage />) },
  {
    path: '/o/:ontologyKey/w/:lensKey',
    element: <WorkbenchLayout />,
    children: [
      { index: true, element: <HomePage /> },
      { path: 't/:typeKey', element: <TypeTablePage /> },
      { path: 'e/:typeKey/:id', element: <EntityDetailPage /> },
      { path: 'explore', element: suspended(<ExplorePage />) },
      { path: 'query', element: suspended(<QueryPage />) },
      { path: 'search', element: suspended(<AdvancedSearchPage />) },
      { path: 'ai', element: suspended(<AiPage />) },
      { path: 'rulesets', element: suspended(<RulesetsPage />) },
      { path: 'changesets', element: suspended(<ChangesetsPage />) },
      { path: 'changesets/:changesetId', element: suspended(<ChangesetDetailPage />) },
      { path: 'journal', element: suspended(<JournalPage />) },
      { path: 'app-data', element: suspended(<AppDataPage />) },
    ],
  },
  {
    path: '/o/:ontologyKey/studio',
    element: <StudioLayout />,
    children: [
      { index: true, element: <Navigate to="schema/graph" replace /> },
      { path: 'schema', element: <Navigate to="graph" replace /> },
      // One page element for every schema address: switching views keeps it mounted.
      { path: 'schema/graph', element: suspended(<SchemaPage />) },
      { path: 'schema/types', element: suspended(<SchemaPage />) },
      { path: 'schema/types/:kind/:key', element: suspended(<SchemaPage />) },
      { path: 'entity-types/:id', element: suspended(<EntityTypePage />) },
      { path: 'relation-types/:id', element: suspended(<RelationTypePage />) },
      { path: 'lenses', element: suspended(<LensesPage />) },
      { path: 'lenses/:id', element: suspended(<LensDetailPage />) },
      { path: 'search', element: suspended(<SearchPage />) },
      { path: 'search/new', element: suspended(<SearchIndexPage />) },
      { path: 'search/:key', element: suspended(<SearchIndexPage />) },
      { path: 'transfer', element: suspended(<TransferPage />) },
      { path: 'settings', element: suspended(<SettingsPage />) },
      { path: 'access', element: suspended(<AccessPage />) },
    ],
  },
  { path: '*', element: <Navigate to="/" replace /> },
])
