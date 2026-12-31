import '@/renderer/app/open-linked-chat'
import '@/renderer/assets/main.css'

import { HotkeysProvider } from '@tanstack/react-hotkeys'
import { RouterProvider } from '@tanstack/react-router'
import React from 'react'
import ReactDOM from 'react-dom/client'

import { initializeAppRoute } from '@/renderer/app/initialize-app-route'
import { initializeRendererWindow, RendererRoot } from '@/renderer/app/renderer-root'
import { router } from '@/renderer/app/router'
import { installBrowserApi } from '@/renderer/platform/lib/browser-api'
import { followOpenedNotifications, renewPush } from '@/renderer/platform/lib/push'

installBrowserApi()
followOpenedNotifications()
void renewPush()

const reactRoot = ReactDOM.createRoot(document.getElementById('root') as HTMLElement)
const disposeRenderer = initializeRendererWindow(window, { beforeDispose: () => reactRoot.unmount() })
initializeAppRoute()
if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    disposeRenderer()
    window.location.reload()
  })
}

reactRoot.render(
  <React.StrictMode>
    <RendererRoot>
      <HotkeysProvider>
        <RouterProvider router={router} />
      </HotkeysProvider>
    </RendererRoot>
  </React.StrictMode>,
)
