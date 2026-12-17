import { createApp } from 'vue'
import { createRouter, createWebHistory } from 'vue-router'
import App from './App.vue'
import NewProject from './NewProject.vue'
import Settings from './Settings.vue'
import Projects from './Projects.vue'
import Progress from './Progress.vue'
import Review from './Review.vue'
import { reference } from './shared'
import './style.css'

const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/', component: NewProject },
    { path: '/settings', component: Settings },
    { path: '/projects', component: Projects },
    { path: '/jobs/:jobId', component: Progress, props: true },
    { path: '/jobs/:jobId/clips', component: Review, props: true },
    { path: '/:pathMatch(.*)*', beforeEnter(to) {
      location.replace(reference(to.fullPath))
      return false
    }, component: Projects },
  ],
})
createApp(App).use(router).mount('#app')
