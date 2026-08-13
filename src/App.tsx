import { useUiStore } from '@/stores/ui-store'
import { Titlebar } from '@/components/Titlebar'
import { Sidebar } from '@/components/Sidebar'
import { EditorPane } from '@/components/EditorPane'
import { Toast } from '@/components/Toast'

function App() {
  const sidebarOpen = useUiStore((s) => s.sidebarOpen)

  return (
    <div className="app">
      <Titlebar />
      <div className="shell" data-sidebar={sidebarOpen ? 'open' : 'closed'}>
        <Sidebar />
        <EditorPane />
      </div>
      <Toast />
    </div>
  )
}

export default App
