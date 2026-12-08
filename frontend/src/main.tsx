import React from 'react'
import ReactDOM from 'react-dom/client'
import { createBrowserRouter, RouterProvider } from 'react-router-dom'

import { App } from './App'
import './index.css'
import { Ingest } from './pages/Ingest'
import { JobProgress } from './pages/JobProgress'
import { Review } from './pages/Review'
import { Settings } from './pages/Settings'
import { Campaigns } from './pages/Campaigns'
import { useCampaignFeatures } from './useCampaignFeatures'

function CampaignPage() {
  const enabled = useCampaignFeatures()
  return enabled ? <Campaigns /> : <p className="pt-14 text-sm text-ink-300">Campaign awareness is disabled. Enable it in Settings to manage campaigns.</p>
}

const router = createBrowserRouter([
  {
    path: '/',
    element: <App />,
    children: [
      { index: true, element: <Ingest /> },
      { path: 'jobs/:jobId', element: <JobProgress /> },
      { path: 'jobs/:jobId/clips', element: <Review /> },
      { path: 'settings', element: <Settings /> },
      { path: 'campaigns', element: <CampaignPage /> },
    ],
  },
])

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <RouterProvider router={router} />
  </React.StrictMode>,
)
