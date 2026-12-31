import { createApp } from 'vue'
import { createHead } from '@unhead/vue/client'
import { createRouter, createWebHistory } from 'vue-router'
import { createVuetify } from 'vuetify'
import 'vuetify/styles'
import * as components from 'vuetify/components'
import * as directives from 'vuetify/directives'
import '@mdi/font/css/materialdesignicons.css'
import 'leaflet/dist/leaflet.css'
import { initializeAnalytics } from './utils/analytics';
import { loadRuntimeConfig } from './utils/runtimeConfig'
import { prepareDomainMigration } from './utils/domainMigration'

async function bootstrap() {
  // El token de correo nunca entra en el router, Analytics ni almacenamiento.
  const esComprobarCorreo = /^\/comprobar\/?$/.test(location.pathname)
  const esAvisarCorreo = /^\/avisar\/?$/.test(location.pathname)
  const esEnlaceCorreo = esComprobarCorreo || esAvisarCorreo || /^\/notificaciones\/?$/.test(location.pathname);
  let enlaceCorreo = null
  if (esEnlaceCorreo) {
    const fragment = new URLSearchParams(location.hash.slice(1))
    const campo = esComprobarCorreo || esAvisarCorreo ? 'choice' : 'action'
    const soloUno = fragment.getAll('token').length === 1 && fragment.getAll(campo).length === 1
    enlaceCorreo = { [campo]: soloUno ? fragment.get(campo) : '', token: soloUno ? fragment.get('token') : '' }
    history.replaceState(history.state, '', location.pathname)
    // Otro enlace de correo puede abrirse en la misma pestaña con solo cambiar el fragmento.
    window.addEventListener('hashchange', () => { if (location.hash) location.reload() })
  } else {
    const shouldContinue = prepareDomainMigration(import.meta.env.VITE_LEGACY_ORIGIN)
    if (!shouldContinue) return
  }

  const [{ default: App }, { default: routes }] = await Promise.all([
    import('./App.vue'),
    import('./router/index')
  ])
  const runtimeConfig = await loadRuntimeConfig()
  const vuetify = createVuetify({
  components,
  directives,
  icons: {
    defaultSet: 'mdi',
  },
  theme: {
    defaultTheme: 'myCustomTheme',
    themes: {
      myCustomTheme: {
        dark: false,
        colors: {
          primary: runtimeConfig.APP_PRIMARY_COLOR,
          secondary: runtimeConfig.APP_SECONDARY_COLOR,
          success: runtimeConfig.APP_SUCCESS_COLOR,
          error: runtimeConfig.APP_ERROR_COLOR,
          warning: runtimeConfig.APP_WARNING_COLOR,
          info: runtimeConfig.APP_INFO_COLOR,
          background: runtimeConfig.APP_BACKGROUND_COLOR,
        }
      }
    }
  }
  })

  if (esEnlaceCorreo) {
    const { default: PaginaCorreo } = esComprobarCorreo
      ? await import('./components/ComprobarIncidencia.vue')
      : esAvisarCorreo
        ? await import('./components/AvisarAyuntamiento.vue')
        : await import('./components/NotificacionesCorreo.vue')
    createApp(PaginaCorreo, enlaceCorreo).use(vuetify).mount('#app')
    return
  }

  const router = createRouter({
    history: createWebHistory(),
    routes
  })

  const head = createHead()

  const app = createApp(App)

  app.use(router)
  app.use(vuetify)
  app.use(head)

  initializeAnalytics();

  app.mount('#app')
}

bootstrap()
