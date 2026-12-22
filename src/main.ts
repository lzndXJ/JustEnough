import './compat.ts'
import { createApp } from 'vue'
import App from './app/App.vue'
import './app/style.css'
import './app/workspace.css'

// 旧书签也进入选图页，避免在浏览器历史中多留一次跳转。
const base = import.meta.env.BASE_URL
if (base.startsWith('/') && location.pathname !== base) {
  history.replaceState(null, '', base + location.search + location.hash)
}

createApp(App).mount('#app')
