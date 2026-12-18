import { createApp } from 'vue'
import { createRouter, createWebHistory } from 'vue-router'
import App from './app/App.vue'
import Home from './app/Home.vue'
import AfterSales from './host/AfterSales.vue'
import './app/style.css'
import './app/workspace.css'
import './host/after-sales.css'

const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  routes: [
    { path: '/', component: Home, meta: { title: '截图隐私处理' } },
    { path: '/demo/after-sales', component: AfterSales, meta: { title: '模拟售后' } },
    { path: '/:pathMatch(.*)*', redirect: '/' },
  ],
  scrollBehavior: () => ({ top: 0 }),
})

router.afterEach((to, _from, failure) => {
  if (failure) return
  document.title = to.meta.title + ' · JustEnough'
})

createApp(App).use(router).mount('#app')
