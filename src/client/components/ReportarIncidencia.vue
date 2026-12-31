<template>
  <div>
    <v-dialog 
      v-model="dialog" 
      :close-on-back="$route.query.privacidadCorreo !== '1'"
      :max-width="$vuetify.display.smAndDown ? '99%' : '600px'"
      :fullscreen="$vuetify.display.xs"
    >
      <v-card>
        <v-card-title class="d-flex justify-space-between align-center">
          Añadir nuevo
          <v-btn icon @click="cerrar">
            <v-icon>mdi-close</v-icon>
          </v-btn>
        </v-card-title>
        <v-card-text class="pb-0">
          <v-alert v-if="instruccionesRegistro" color="grey" elevation="1" class="aviso-formulario">
            <v-row align="center" no-gutters>
              <v-col cols="2" class="text-center">
                <v-icon>mdi-information</v-icon>
              </v-col>
              <v-col cols="10" class="pl-2">
                <span class="text-caption">{{ instruccionesRegistro }}</span>
              </v-col>
            </v-row>
          </v-alert>
        </v-card-text>
        <v-card-text>
          <v-form ref="form" @submit.prevent="enviarIncidencia" v-model="formValido">
            <v-divider class="my-4"><span style="color: grey;">Información</span></v-divider>
            <v-select
              v-model="incidencia.tipo_id"
              :items="tiposIncidencias"
              item-value="id"
              item-title="nombre"
              label="Tipo"
              :rules="[v => !!v || 'El tipo es necesario']"
              required
              class="mt-4"
            >         
              <!-- Personalizar cada item del dropdown -->
              <template v-slot:item="{ props, item }">
                <v-list-item v-bind="props" density="compact">
                  <template v-slot:prepend>
                    <v-icon size="small">{{ item.raw.icono }}</v-icon>
                  </template>
                  <template v-slot:title>
                    {{ item.raw.nombre }}
                  </template>
                </v-list-item>
              </template>
              
              <!-- Personalizar el valor seleccionado -->
              <template v-slot:selection="{ item }">
                <v-icon size="small" class="mr-3" color="grey-darken-1">{{ item.raw.icono }}</v-icon>
                <span class="text-caption">{{ item.raw.nombre }}</span>
              </template>
            </v-select>
            
            <v-textarea
              v-model="incidencia.descripcion"
              class="descripcion-con-etiquetas"
              label="Descripción"
              hint="Puedes añadir una etiqueta para una campaña, por ejemplo #dia-medioambiente o #AMAElPisuerga."
              persistent-hint
              :rules="[
                v => !!v || 'La descripción es necesaria',
                v => !v || v.length <= 500 || 'La descripción es muy larga. Máximo 500 caracteres.'
              ]"
              counter="500"
              maxlength="500"
              required
              rows="5"
              auto-grow
              :error="incidencia.descripcion && incidencia.descripcion.length > 500"
            >
              <template v-slot:prepend>
                <v-icon size="small">mdi-text</v-icon>
              </template>
                <template v-slot:append-inner>
                <div class="mic-container">
                  <v-icon
                    v-if="reconocimientoVozDisponible"
                    @click="activarReconocimientoVoz"
                    :color="reconocimientoVozActivo ? 'primary' : 'grey'"
                    :class="{ 'pulsating': reconocimientoVozActivo }"
                  >
                    mdi-microphone
                  </v-icon>
                </div>
              </template>
            </v-textarea>
            
            <v-text-field
              v-model="incidencia.latitud"
              label="Latitud"
              type="number"
              step="any"
              :rules="[v => !!v || 'La latitud es necesaria']"
              required
              @input="obtenerDireccion"
              style="display: none;"
            ></v-text-field>
            
            <v-text-field
              v-model="incidencia.longitud"
              label="Longitud"
              type="number"
              step="any"
              :rules="[v => !!v || 'La longitud es necesaria']"
              required
              @input="obtenerDireccion"
              style="display: none;"
            ></v-text-field>

            <v-textarea
              v-model="direccion"
              label="Dirección"
              readonly
              dense
              auto-grow
              rows="2"
              row-height="18"
              class="mb-0 mt-3"
              :rules="[validarCoordenadas]"
              :error-messages="validarCoordenadas() !== true ? [validarCoordenadas()] : []"
            >
              <template v-slot:prepend>
                <v-icon size="small">mdi-map-marker</v-icon>
              </template>
            </v-textarea>

            <v-row justify="center" class="mb-4 mt-1">
              <v-col cols="6" class="text-center">
                <v-btn @click="obtenerUbicacion" color="secondary" :loading="obteniendoUbicacion" size="small">
                  <v-icon left size="small">mdi-map-marker</v-icon>
                  &nbsp;Tu ubicación
                </v-btn>
              </v-col>
              <v-col cols="6" class="text-center">
                <v-btn @click="seleccionarEnMapa" color="secondary" size="small">
                  <v-icon left size="small">mdi-map</v-icon>
                  &nbsp;Clic en mapa
                </v-btn>
              </v-col>
            </v-row>

            <MiniMapa
                v-if="incidencia.latitud && incidencia.longitud && validarCoordenadas() === true"
                :latitud="parseFloat(incidencia.latitud)"
                :longitud="parseFloat(incidencia.longitud)"
                class="mb-5"
              />

            <v-divider class="my-4"><span style="color: grey;">Fotos</span></v-divider>
            <v-row class="mt-4">
              <v-col cols="6 px-1">
                <v-btn block color="secondary" @click="tomarFoto" :loading="procesandoImagenes" :disabled="incidencia.imagenes.length >= 2 || procesandoImagenes">
                  <v-icon start>mdi-camera</v-icon>
                  Hacer foto
                </v-btn>
              </v-col>
              <v-col cols="6 px-1">
                <v-btn block color="secondary" @click="abrirSelectorArchivos" :loading="procesandoImagenes" :disabled="incidencia.imagenes.length >= 2 || procesandoImagenes">
                  <v-icon start>mdi-upload</v-icon>
                  Subir fotos
                </v-btn>
              </v-col>
            </v-row>

            <v-list v-if="incidencia.imagenes.length > 0" class="mt-3">
              <v-list-item v-for="(imagen, index) in incidencia.imagenes" :key="index">
                <template v-slot:prepend>
                  <v-icon size="small">mdi-file-image</v-icon>
                </template>
                <v-list-item-title>{{ imagen.name }}</v-list-item-title>
                <template v-slot:append>
                  <v-btn icon="mdi-delete" variant="text" @click="removeImage(index)"></v-btn>
                </template>
              </v-list-item>
            </v-list>

            <v-row v-if="previewUrls.length > 0" class="mt-3">
              <v-col v-for="(url, index) in previewUrls" :key="index" cols="6">
                <v-img
                  :src="url"
                  aspect-ratio="1"
                  class="grey lighten-2"
                  cover
                >
                  <template v-slot:placeholder>
                    <v-row class="fill-height ma-0" align="center" justify="center">
                      <v-progress-circular indeterminate color="grey lighten-5"></v-progress-circular>
                    </v-row>
                  </template>
                </v-img>
              </v-col>
            </v-row>

            <input
              type="file"
              accept="image/*"
              capture="environment"
              ref="cameraInput"
              style="display: none"
              @change="onCameraCapture"
            >

            <input
              type="file"
              accept="image/*"
              ref="fileInput"
              style="display: none"
              @change="onFilesSelected"
              multiple
            >

            <div class="subtitle-text d-flex align-center justify-center mt-4">
              <v-icon color="grey" class="mr-2">mdi-information</v-icon>
              <span color="grey">Máx. 2 fotos (preferiblemente en horizontal)<br/>No incluyas caras, matrículas o info personal</span>
            </div>

            <v-divider class="my-4"><span style="color: grey;">Tus datos</span></v-divider>

            <v-text-field
              v-model="incidencia.nombre"
              :label="notificacionesHabilitadas ? 'Tu nombre o apodo *' : 'Tu nombre o apodo'"
              :rules="[
                v => !!v || 'El nombre o apodo es necesario',
                v => /^[a-zA-Z0-9áéíóúÁÉÍÓÚñÑ\s]{1,20}$/.test(v) || 'Solo letras, números y espacios. Máximo 20 caracteres.'
              ]"
              counter="20"
              maxlength="20"
              required
              class="mt-4"
            >
              <template v-slot:prepend>
                <v-icon>mdi-account</v-icon>
              </template>
            </v-text-field>
            
            <template v-if="notificacionesHabilitadas">
              <v-text-field
                v-model="correoNotificaciones"
                @update:model-value="correoEditado"
                label="Correo electrónico (opcional)"
                type="email"
                autocomplete="email"
                maxlength="254"
                hide-details
                class="mt-1 mb-2"
              >
                <template v-slot:prepend><v-icon>mdi-email-outline</v-icon></template>
              </v-text-field>
              <p class="text-caption text-medium-emphasis ml-10 mb-2" style="line-height: 1.4;">
                <template v-if="recordatorioAdicionalHabilitado">Recibe avisos de esta incidencia y un recordatorio más si sigue pendiente. Conserva la opción de gestionarla más adelante. Tu correo no será público.</template>
                <template v-else>Recibe avisos sobre esta incidencia y conserva la opción de gestionarla más adelante. Tu correo no será público.</template>
                <template v-if="recordatorioMunicipalHabilitado"> Si no confirmas que has avisado, te lo recordaremos.</template>
                {{ ' ' }}<a ref="enlacePrivacidad" href="#privacidad-correo" @click.prevent="abrirPrivacidad"
                   style="color: rgb(var(--v-theme-primary)); text-decoration: underline;">Cómo usamos tu correo</a>
              </p>
              <div v-if="correoNotificaciones && !correoConsentido" class="ml-10 mb-3">
                <p class="text-caption text-medium-emphasis">Correo recordado. Solo recibirás avisos de esta incidencia si lo autorizas.</p>
                <v-btn variant="outlined" size="small" color="primary" class="mt-1" @click="correoConsentido = true">Recibir avisos por correo</v-btn>
              </div>
              <v-dialog v-model="mostrarPrivacidad" :close-on-back="false" max-width="480" scrollable aria-labelledby="privacidad-correo-titulo">
                <v-card>
                  <v-card-title id="privacidad-correo-titulo" class="text-wrap">Cómo usamos tu correo</v-card-title>
                  <v-card-text>
                    <p>{{ privacidadController }} es la responsable de tus datos. Usaremos tu correo con tu consentimiento para avisarte y facilitar futuras gestiones de esta incidencia. No será público. Lo conservaremos mientras exista la incidencia, salvo que lo elimines.</p>
                    <p v-if="recordatorioMunicipalHabilitado" class="mt-3">Como máximo recibirás {{ recordatorioAdicionalHabilitado ? 'cinco' : 'cuatro' }} avisos: novedades, recordatorio y cierre, más un recordatorio a partir de 24 horas si no confirmas que ya has avisado al organismo responsable.<template v-if="recordatorioAdicionalHabilitado"> También un único recordatorio adicional si sigue pendiente, al menos 30 días después del anterior.</template></p>
                    <p v-else-if="recordatorioAdicionalHabilitado" class="mt-3">Como máximo recibirás cuatro avisos: novedades, recordatorio y cierre, más un único recordatorio adicional si sigue pendiente, al menos 30 días después del anterior.</p>
                    <p class="mt-3">Desde el enlace de cada correo podrás cancelar los avisos o eliminar tu correo. También puedes escribir a <a :href="`mailto:${privacidadContact}`" style="overflow-wrap: anywhere;">{{ privacidadContact }}</a>, indicando qué incidencia es.</p>
                    <p class="mt-3">También puedes solicitar el acceso, rectificación o supresión de tus datos, limitar u oponerte a su uso, pedir su portabilidad o reclamar ante la <a href="https://www.aepd.es/" target="_blank" rel="noopener noreferrer">AEPD</a>.</p>
                    <details v-if="privacidadAdditionalInfo" class="mt-3 text-caption"><summary>Más información sobre privacidad</summary><p class="mt-2">Para enviar los avisos usamos un servicio de correo. El mensaje puede incluir el tipo, calle, nombre o apodo y foto ya públicos.</p><p class="mt-2">{{ privacidadAdditionalInfo }}</p></details>
                  </v-card-text>
                  <v-card-actions class="px-4 pb-4 pt-2"><v-btn block variant="flat" color="primary" @click="mostrarPrivacidad = false">Cerrar</v-btn></v-card-actions>
                </v-card>
              </v-dialog>
            </template>
            <v-checkbox
              v-model="recordarNombre"
              :label="notificacionesHabilitadas ? 'Recordar mi nombre y correo' : 'Recordar mi nombre'"
              class="mb-4"
              @update:model-value="cambiarRecordar"
            ></v-checkbox>

            <v-checkbox
              v-model="aceptaLicencia"
              :rules="[v => !!v || 'Debes aceptar los términos de la licencia para continuar']"
              required
            >
              <template v-slot:label>
                <div class="subtitle-text licencia-text">
                  Acepto que el texto y las fotos subidas serán publicados bajo licencia 
                  <a href="https://creativecommons.org/licenses/by-sa/4.0/" target="_blank" rel="noopener noreferrer" style="text-decoration: underline;">CC BY-SA 4.0</a>
                </div>
              </template>
            </v-checkbox>
            
            <div v-if="captchaEnabled" ref="captchaContainer" class="frc-captcha" :data-sitekey="friendlyCaptchaSitekey" data-lang="es"></div>

            <div class="subtitle-text">Se guardará una versión anonimizada de tu IP para evitar abusos</div>

            <v-dialog v-model="mostrarDialogoIncidenciasCercanas" max-width="500px">
              <v-card>
                <v-card-title>
                  Posible duplicada
                </v-card-title>
                <v-card-text>
                  <p>Hay {{ incidenciasCercanas.length }} incidencia{{ incidenciasCercanas.length !== 1 ? 's' : '' }} cercana{{ incidenciasCercanas.length !== 1 ? 's' : '' }} similar{{ incidenciasCercanas.length !== 1 ? 'es' : '' }}. Por favor compruébela{{ incidenciasCercanas.length !== 1 ? 's' : '' }} primero y no rellene una duplicada.</p>
                  
                  <v-list>
                    <v-list-item v-for="incidencia in incidenciasCercanas" :key="incidencia.id" @click="abrirIncidenciaCercana(incidencia.id)">
                      <template v-slot:prepend>
                        <v-avatar size="50">
                          <v-img :src="incidencia.imagenes && incidencia.imagenes.length > 0 ? incidencia.imagenes[0].ruta_imagen : ''" cover></v-img>
                        </v-avatar>
                      </template>
                      <v-list-item-title>{{ incidencia.tipo }}</v-list-item-title>
                      <v-list-item-subtitle>
                        {{ incidencia.descripcion.substring(0, 50) }}...
                      </v-list-item-subtitle>
                      <v-list-item-subtitle class="mt-1">
                        A {{ incidencia.distancia }} m.
                      </v-list-item-subtitle>
                    </v-list-item>
                  </v-list>
                </v-card-text>
                <v-card-actions>
                  <v-spacer></v-spacer>
                  <v-btn color="primary" text @click="cerrarDialogoIncidenciasCercanas">
                    No, es una diferente
                  </v-btn>
                </v-card-actions>
              </v-card>
            </v-dialog>

            <v-row justify="center">
              <v-col cols="12" class="text-center">
                <v-btn
                  color="primary"
                  @click="enviarIncidencia"
                  :loading="enviando"
                  :disabled="!formValido || enviando || !incidencia.imagenes || incidencia.imagenes.length === 0 || !aceptaLicencia"
                  :class="{ 'v-btn--disabled': !incidencia.imagenes || incidencia.imagenes.length === 0 }"
                >
                  {{ enviando ? 'Enviando...' : 'Enviar' }}
                  <v-tooltip v-if="!incidencia.imagenes || incidencia.imagenes.length === 0">
                    <span>Añade al menos una foto</span>
                  </v-tooltip>
                </v-btn>
                <v-alert
                  v-if="!incidencia.imagenes || incidencia.imagenes.length === 0"
                  type="info"
                  color="grey-lighten-3"
                  class="mt-4 text-caption text-grey-darken-1"
                  dense
                  style="max-width: 300px; margin: 0 auto;"
                >
                Recuerda añadir al menos una foto
                </v-alert>
              </v-col>
            </v-row>
          </v-form>
        </v-card-text>
      </v-card>
    </v-dialog>

    <v-dialog v-model="mostrarDialogoError" max-width="400px">
      <v-card>
        <v-card-title class="headline">Error de ubicación</v-card-title>
        <v-card-text>{{ mensajeError }}</v-card-text>
        <v-card-actions>
          <v-spacer></v-spacer>
          <v-btn color="primary" text @click="mostrarDialogoError = false">Cerrar</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>

    <!-- Notificación de errores mejorada -->
    <NotificacionError
      v-model="mostrarNotificacion"
      :mensaje="notificacionMensaje"
      :tipo="notificacionTipo"
      :duracion="6000"
      :accion="notificacionAccion"
      :accion-deshabilitada="enviando || procesandoImagenes"
      @accion="reintentarEnvio"
    />
  </div>
</template>

<script>
import { ref, watch, onMounted, onUnmounted, nextTick } from 'vue'
import { useDisplay } from 'vuetify'
import axios from 'axios'
import { WidgetInstance } from 'friendly-challenge'
import { useRoute, useRouter } from 'vue-router';
import DetalleIncidencia from './DetalleIncidencia.vue';
import { enviarEventoMatomo } from '../utils/analytics';
import { useIncidenciasUsuarioStore } from '../store/incidenciasUsuarioStore'
import MiniMapa from './MiniMapa.vue';
import NotificacionError from './NotificacionError.vue';
import { getClientErrorMessage, getLocationErrorMessage } from '../utils/errorHandler';
import { parseTipoId, sortTiposByConfiguredOrder } from '../utils/tipoRoutes';
import { getRuntimeConfig } from '../utils/runtimeConfig';

const TIPOS_INCIDENCIAS_INICIALES = JSON.parse(import.meta.env.VITE_TIPOS_INCIDENCIAS_INICIALES || '[]')

export default {
  name: 'ReportarIncidencia',
  components: {
    DetalleIncidencia,
    MiniMapa,
    NotificacionError
  },
  props: {
    modelValue: Boolean,
    ubicacionSeleccionada: {
      type: Object,
      default: () => ({})
    },
    correoTemporal: {
      type: String,
      default: ''
    },
    correoTemporalConsentido: { type: Boolean, default: false },
    datosFormulario: {
      type: Object,
      default: () => ({})
    },
    etiquetaInicial: {
      type: String,
      default: ''
    },
    todasLasIncidencias: {
      type: Array,
      default: () => []
    }
  },
  emits: ['update:modelValue', 'incidencia-creada', 'seleccionar-en-mapa', 'actualizar-datos', 'incidencia-seleccionada', 'actualizar-correo', 'actualizar-consentimiento-correo'],
  setup(props, { emit }) {
    const runtimeConfig = getRuntimeConfig()
    const CIUDAD_LAT_MIN = Number(runtimeConfig.CIUDAD_LAT_MIN)
    const CIUDAD_LAT_MAX = Number(runtimeConfig.CIUDAD_LAT_MAX)
    const CIUDAD_LON_MIN = Number(runtimeConfig.CIUDAD_LON_MIN)
    const CIUDAD_LON_MAX = Number(runtimeConfig.CIUDAD_LON_MAX)
    const { smAndDown, xs } = useDisplay()
    const dialog = ref(props.modelValue)
    const form = ref(null)
    const formValido = ref(false)
    const route = useRoute()
    const getTipoIdDesdeRuta = () => (
      route.name === 'TipoCategoria' ? parseTipoId(route.params.id) ?? '' : ''
    )
    const createInitialIncidencia = () => ({
      descripcion: '',
      latitud: null,
      longitud: null,
      nombre: '',
      ...props.datosFormulario,
      tipo_id: props.datosFormulario?.tipo_id || getTipoIdDesdeRuta(),
      imagenes: Array.isArray(props.datosFormulario?.imagenes) ? props.datosFormulario.imagenes : []
    })
    const incidencia = ref(createInitialIncidencia())
    const tiposIncidencias = ref([])
    const previewUrls = ref([])
    const enviando = ref(false)
    const direccion = ref('')
    const captchaContainer = ref(null)
    const captchaSolution = ref(null)
    const captchaEnabled = runtimeConfig.FRIENDLYCAPTCHA_ENABLED === 'true';
    const captchaWidget = ref(null)
    const friendlyCaptchaSitekey = ref(runtimeConfig.FRIENDLYCAPTCHA_SITEKEY)
    const mostrarDialogoError = ref(false)
    const mensajeError = ref('')
    const mostrarNotificacion = ref(false)
    const notificacionTipo = ref('error')
    const notificacionMensaje = ref('')
    const notificacionAccion = ref('')
    const obteniendoUbicacion = ref(false)
    const incidenciasCercanas = ref([])
    const mostrarDialogoIncidenciasCercanas = ref(false)
    const router = useRouter();
    const reconocimientoVozActivo = ref(false)
    const reconocimientoVozDisponible = ref(false)
    let reconocimientoVoz = null
    const notificacionesHabilitadas = runtimeConfig.NOTIFICATIONS_ENABLED === true || runtimeConfig.NOTIFICATIONS_ENABLED === 'true'
    const recordatorioAdicionalHabilitado = notificacionesHabilitadas && (runtimeConfig.NOTIFICATIONS_MANUAL_ENABLED === true || runtimeConfig.NOTIFICATIONS_MANUAL_ENABLED === 'true') && runtimeConfig.NOTIFICATIONS_MANUAL_CONSENT_VERSION === 'v5-manual-extra'
    const recordatorioMunicipalHabilitado = notificacionesHabilitadas && (runtimeConfig.NOTIFICATIONS_MUNICIPAL_REMINDER_ENABLED === true || runtimeConfig.NOTIFICATIONS_MUNICIPAL_REMINDER_ENABLED === 'true') && runtimeConfig.NOTIFICATIONS_MUNICIPAL_CONSENT_VERSION === 'v6-municipal-24h'
    const privacidadController = runtimeConfig.NOTIFICATIONS_PRIVACY_CONTROLLER
    const privacidadContact = runtimeConfig.NOTIFICATIONS_PRIVACY_CONTACT
    const privacidadAdditionalInfo = runtimeConfig.NOTIFICATIONS_PRIVACY_ADDITIONAL_INFO
    const correoNotificaciones = ref(notificacionesHabilitadas ? props.correoTemporal : '')
    const correoConsentido = ref(Boolean(notificacionesHabilitadas && props.correoTemporal && props.correoTemporalConsentido))
    const correoEditado = valor => { correoConsentido.value = Boolean(valor?.trim()) }
    const mostrarPrivacidad = ref(false)
    const enlacePrivacidad = ref(null)
    const recordarNombre = ref(!notificacionesHabilitadas)

    const abrirPrivacidad = async () => {
      if (mostrarPrivacidad.value) return
      await router.push({ query: { ...route.query, privacidadCorreo: '1' } })
      mostrarPrivacidad.value = true
    }
    watch(() => route.query.privacidadCorreo, async (valor, anterior) => {
      if (anterior === '1' && valor !== '1') {
        mostrarPrivacidad.value = false
        await nextTick()
        enlacePrivacidad.value?.focus()
      }
    })
    watch(mostrarPrivacidad, (abierta) => {
      if (!abierta && route.query.privacidadCorreo === '1') router.back()
    })
    watch(correoNotificaciones, valor => {
      if (notificacionesHabilitadas) emit('actualizar-correo', valor)
    })
    watch(correoConsentido, valor => {
      if (notificacionesHabilitadas) emit('actualizar-consentimiento-correo', valor)
    })
    const cameraInput = ref(null)
    const fileInput = ref(null)
    const aceptaLicencia = ref(false)
    const procesandoImagenes = ref(false)
    const { incidenciasUsuario, añadirIncidenciaUsuario } = useIncidenciasUsuarioStore()
    const instruccionesRegistro = ref(getRuntimeConfig().VITE_INSTRUCCIONES_REGISTRO || '')

    const validarCoordenadas = () => {
      if (!incidencia.value.latitud || !incidencia.value.longitud) {
        return true; // No mostrar error si los campos están vacíos
      }
      const lat = parseFloat(incidencia.value.latitud);
      const lon = parseFloat(incidencia.value.longitud);
      if (isNaN(lat) || isNaN(lon) || 
          lat < CIUDAD_LAT_MIN || lat > CIUDAD_LAT_MAX ||
          lon < CIUDAD_LON_MIN || lon > CIUDAD_LON_MAX) {
        return 'Ubicación fuera de la zona habilitada';
      }
      return true;
    };

    const cerrar = () => {
      dialog.value = false
    }

    const aplicarEtiquetaInicial = () => {
      const etiqueta = props.etiquetaInicial ? `#${props.etiquetaInicial}` : ''
      if (!etiqueta) return

      const descripcionContieneEtiqueta = incidencia.value.descripcion
        .split(/\s+/)
        .some(fragmento => fragmento.toLocaleLowerCase('es') === etiqueta.toLocaleLowerCase('es'))

      if (!descripcionContieneEtiqueta) {
        incidencia.value.descripcion = incidencia.value.descripcion
          ? `${etiqueta} ${incidencia.value.descripcion}`
          : etiqueta
      }
    }

    const tomarFoto = () => {
      if (cameraInput.value && incidencia.value.imagenes.length < 2) {
        cameraInput.value.click()
      }
    }

    const abrirSelectorArchivos = () => {
      if (fileInput.value && incidencia.value.imagenes.length < 2) {
        fileInput.value.click()
      }
    }

    const MAX_IMAGE_UPLOAD_BYTES = 5 * 1024 * 1024
    const TARGET_IMAGE_UPLOAD_BYTES = Math.floor(4.5 * 1024 * 1024)
    const MAX_IMAGE_DIMENSION = 1920

    const loadImage = (file) => new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file)
      const image = new Image()
      image.onload = () => {
        URL.revokeObjectURL(url)
        resolve(image)
      }
      image.onerror = () => {
        URL.revokeObjectURL(url)
        reject(new Error('No se pudo leer la imagen'))
      }
      image.src = url
    })

    const canvasToBlob = (canvas, quality) => new Promise((resolve, reject) => {
      canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('No se pudo optimizar la imagen')), 'image/jpeg', quality)
    })

    const optimizarImagen = async (file) => {
      if (file.size <= TARGET_IMAGE_UPLOAD_BYTES) return { file, optimizada: false }

      const image = await loadImage(file)
      let scale = Math.min(1, MAX_IMAGE_DIMENSION / Math.max(image.naturalWidth, image.naturalHeight))
      let blob

      for (const quality of [0.84, 0.74, 0.64]) {
        const canvas = document.createElement('canvas')
        canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
        canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
        const context = canvas.getContext('2d')
        context.drawImage(image, 0, 0, canvas.width, canvas.height)
        blob = await canvasToBlob(canvas, quality)
        if (blob.size <= TARGET_IMAGE_UPLOAD_BYTES) break
        scale *= 0.72
      }

      if (!blob || blob.size > MAX_IMAGE_UPLOAD_BYTES) {
        throw new Error('No hemos podido reducir esta foto lo suficiente. Prueba con otra imagen.')
      }

      const filename = `${file.name.replace(/\.[^.]+$/, '') || 'foto'}.jpg`
      return {
        file: new File([blob], filename, { type: 'image/jpeg', lastModified: Date.now() }),
        optimizada: true
      }
    }

    const añadirImagenes = async (files) => {
      const newImages = Array.from(files || []).slice(0, 2 - incidencia.value.imagenes.length)
      if (!newImages.length) return

      procesandoImagenes.value = true
      try {
        const resultados = await Promise.all(newImages.map(async (file) => {
          try {
            return await optimizarImagen(file)
          } catch (error) {
            return { error }
          }
        }))
        const imagenesPreparadas = resultados.filter((resultado) => resultado.file).map((resultado) => resultado.file)
        incidencia.value.imagenes = [...incidencia.value.imagenes, ...imagenesPreparadas].slice(0, 2)
        if (imagenesPreparadas.length) updatePreviewUrls()

        const fallidas = resultados.filter((resultado) => resultado.error).length
        if (fallidas) {
          notificacionMensaje.value = 'No se pudo preparar una foto. Prueba con otra imagen en formato JPG, PNG o WebP.'
          notificacionTipo.value = 'error'
          notificacionAccion.value = ''
          mostrarNotificacion.value = true
        }
      } finally {
        procesandoImagenes.value = false
      }
    }

    const onFilesSelected = async (event) => {
      await añadirImagenes(event.target.files)
      event.target.value = ''
    }

    const onCameraCapture = async (event) => {
      await añadirImagenes(event.target.files)
      event.target.value = ''
    }

    const removeImage = (index) => {
      incidencia.value.imagenes.splice(index, 1)
      updatePreviewUrls()
    }

    const updatePreviewUrls = () => {
      previewUrls.value = incidencia.value.imagenes.map(file => URL.createObjectURL(file))
    }

    const obtenerTiposIncidencias = async () => {
      try {
        const response = await axios.get('/api/incidencias/tipos')
        tiposIncidencias.value = sortTiposByConfiguredOrder(response.data
          .map(tipo => ({
            ...tipo,
            icono: tipo.icono || TIPOS_INCIDENCIAS_INICIALES.find(t => t.tipo === tipo.nombre)?.icono || 'mdi-circle'
          })))
      } catch (error) {
        console.error('Error al obtener tipos de incidencias:', error)
      }
    }

    const obtenerDireccion = async () => {
      if (incidencia.value.latitud && incidencia.value.longitud) {
        const validacionResult = validarCoordenadas();
        if (validacionResult === true) {
          const url = `https://nominatim.openstreetmap.org/reverse?format=json&lat=${incidencia.value.latitud}&lon=${incidencia.value.longitud}&zoom=18&addressdetails=1&accept-language=es`
      try {
        const response = await fetch(url)
        const data = await response.json()
        direccion.value = data.display_name
        incidencia.value.barrio = data.address.suburb || data.address.neighbourhood || data.address.city || data.address.town || data.address.hamlet || data.address.village || ''
        incidencia.value.direccion_json = JSON.stringify(data.address)
      } catch (error) {
        console.error('Error al obtener la dirección:', error)
        direccion.value = 'No se pudo obtener la dirección'
        incidencia.value.barrio = ''
        incidencia.value.direccion_json = null
        // No mostramos error al usuario ya que esto es secundario
      }
        } else {
          incidencia.value.barrio = ''
          incidencia.value.direccion_json = null
        }
      } else {
        direccion.value = ''
        incidencia.value.barrio = ''
        incidencia.value.direccion_json = null
      }
      if (form.value) {
        form.value.validate()
      }
    }

    const obtenerUbicacion = () => {
      if ("geolocation" in navigator) {
        obteniendoUbicacion.value = true;
        const opciones = {
          enableHighAccuracy: true,
          timeout: 10000,
          maximumAge: 0
        };

        navigator.geolocation.getCurrentPosition(
          async (position) => {
            incidencia.value.latitud = position.coords.latitude;
            incidencia.value.longitud = position.coords.longitude;
            await obtenerDireccion();
            obteniendoUbicacion.value = false;
          },
          (error) => {
            console.error("Error al obtener la ubicación:", error.message);
            const mensajeAmigable = getLocationErrorMessage(error);
            mensajeError.value = mensajeAmigable;
            mostrarDialogoError.value = true;
            obteniendoUbicacion.value = false;
          },
          opciones
        );
      } else {
        mensajeError.value = getLocationErrorMessage({ code: 'UNSUPPORTED' });
        mostrarDialogoError.value = true;
      }
    }

    const enviarIncidencia = async () => {
      const { valid } = await form.value.validate()
      if (!valid) return

      guardarNombre()

      enviando.value = true
      try {
        const formData = new FormData()
        for (const key in incidencia.value) {
          if (key === 'imagenes') {
            incidencia.value[key].forEach((imagen, index) => {
              formData.append(`imagenes`, imagen);
            });
          } else if (incidencia.value[key] !== null && incidencia.value[key] !== undefined) {
            formData.append(key, incidencia.value[key])
          }
        }
        if (notificacionesHabilitadas && correoConsentido.value && correoNotificaciones.value?.trim()) {
          formData.append('notificationEmail', correoNotificaciones.value.trim())
          if (recordatorioAdicionalHabilitado) formData.append('notificationConsentVersion', 'v5-manual-extra')
          if (recordatorioMunicipalHabilitado) formData.append('notificationMunicipalConsentVersion', 'v6-municipal-24h')
        }
        formData.append('direccion', direccion.value)
        formData.append('frc-captcha-solution', captchaSolution.value)

        const response = await axios.post('/api/incidencias', formData);
        const { id, codigoUnico } = response.data;
        
        // Usar el store para añadir la incidencia del usuario
        añadirIncidenciaUsuario(id, codigoUnico)
        
        enviarEventoMatomo('Incidencia', 'Enviar', 'Éxito', incidencia.value.tipo_id);
        emit('incidencia-creada', id, notificacionesHabilitadas ? response.data.notificationStatus : undefined);
        cerrar();
        resetForm();
        emit('actualizar-datos', {
          tipo_id: '',
          descripcion: '',
          latitud: null,
          longitud: null,
          imagenes: [],
          nombre: ''
        });
      } catch (error) {
        console.error('Error al enviar incidencia:', error?.response?.status || error?.code || 'desconocido')
        const mensajeAmigable = getClientErrorMessage(error);
        notificacionMensaje.value = mensajeAmigable;
        notificacionTipo.value = 'error';
        notificacionAccion.value = 'Reintentar';
        mostrarNotificacion.value = true;
      } finally {
        enviando.value = false
      }
    }

    const reintentarEnvio = () => {
      mostrarNotificacion.value = false
      void enviarIncidencia()
    }

    const resetForm = () => {
      incidencia.value = createInitialIncidencia()
      previewUrls.value = []
      direccion.value = ''
      aceptaLicencia.value = false
      correoNotificaciones.value = ''
      correoConsentido.value = false
      if (form.value) {
        form.value.reset()
        form.value.resetValidation()
      }
    }

    const seleccionarEnMapa = () => {
      emit('seleccionar-en-mapa')
      cerrar()
    }

    const verificarIncidenciasCercanas = () => {
      if (incidencia.value.tipo_id && incidencia.value.latitud && incidencia.value.longitud) {
        incidenciasCercanas.value = props.todasLasIncidencias
          .filter(inc => inc.estado === 'activa') // Filtrar solo incidencias activas
          .map(inc => {
            const distancia = calcularDistancia(
              incidencia.value.latitud, 
              incidencia.value.longitud, 
              inc.latitud, 
              inc.longitud
            );
            if (inc.tipo_id === incidencia.value.tipo_id && distancia <= 50) {
              return { ...inc, distancia: Math.round(distancia) };
            }
            return null;
          })
          .filter(Boolean);
        if (incidenciasCercanas.value.length > 0) {
          mostrarDialogoIncidenciasCercanas.value = true;
        }
      } else {
        incidenciasCercanas.value = [];
      }
    };

    const calcularDistancia = (lat1, lon1, lat2, lon2) => {
      const R = 6371e3; // Radio de la Tierra en metros
      const φ1 = lat1 * Math.PI/180;
      const φ2 = lat2 * Math.PI/180;
      const Δφ = (lat2-lat1) * Math.PI/180;
      const Δλ = (lon2-lon1) * Math.PI/180;

      const a = Math.sin(Δφ/2) * Math.sin(Δφ/2) +
                Math.cos(φ1) * Math.cos(φ2) *
                Math.sin(Δλ/2) * Math.sin(Δλ/2);
      const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));

      return R * c; // en metros
    };

    const abrirIncidenciaCercana = (id) => {
      const incidenciaSeleccionada = props.todasLasIncidencias.find(inc => inc.id === id);
      if (incidenciaSeleccionada) {
        emit('incidencia-seleccionada', incidenciaSeleccionada);
        router.push({ name: 'DetalleIncidencia', params: { id: incidenciaSeleccionada.id } });
      }
    };

    const cerrarDialogoIncidenciasCercanas = () => {
      mostrarDialogoIncidenciasCercanas.value = false;
    };

    const verificarSoporteReconocimientoVoz = () => {
      reconocimientoVozDisponible.value = 'webkitSpeechRecognition' in window || 'SpeechRecognition' in window
    }

    const activarReconocimientoVoz = () => {
      if (reconocimientoVozDisponible.value) {
        const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition
        reconocimientoVoz = new SpeechRecognition()
        reconocimientoVoz.lang = 'es-ES'
        reconocimientoVoz.continuous = false
        reconocimientoVoz.interimResults = false

        reconocimientoVoz.onstart = () => {
          reconocimientoVozActivo.value = true
        }

        reconocimientoVoz.onend = () => {
          reconocimientoVozActivo.value = false
        }

        reconocimientoVoz.onresult = (event) => {
          const resultado = event.results[0][0].transcript
          incidencia.value.descripcion += (incidencia.value.descripcion ? ' ' : '') + resultado
        }

        reconocimientoVoz.onerror = (event) => {
          console.error('Error en el reconocimiento de voz:', event.error)
          reconocimientoVozActivo.value = false
          notificacionMensaje.value = 'No se pudo activar el reconocimiento de voz. Por favor, escribe tu descripción.';
          notificacionTipo.value = 'warning';
          notificacionAccion.value = '';
          mostrarNotificacion.value = true;
        }

        reconocimientoVoz.start()
      }
    }

    const cargarNombreGuardado = () => {
      const nombreGuardado = localStorage.getItem('nombreUsuario')
      if (nombreGuardado && !incidencia.value.nombre) {
        incidencia.value.nombre = nombreGuardado
      }
      if (notificacionesHabilitadas) {
        recordarNombre.value = localStorage.getItem('recordarDatosNotificaciones') === 'true'
        if (recordarNombre.value && !correoNotificaciones.value) {
          correoNotificaciones.value = localStorage.getItem('correoNotificaciones') || ''
          correoConsentido.value = false
        }
      }
    }

    const borrarDatosGuardados = () => {
      localStorage.removeItem('nombreUsuario')
      localStorage.removeItem('correoNotificaciones')
      localStorage.removeItem('recordarDatosNotificaciones')
    }

    const cambiarRecordar = valor => {
      if (notificacionesHabilitadas && !valor) borrarDatosGuardados()
    }

    const guardarNombre = () => {
      if (recordarNombre.value && incidencia.value.nombre) {
        localStorage.setItem('nombreUsuario', incidencia.value.nombre)
        if (notificacionesHabilitadas) {
          localStorage.setItem('recordarDatosNotificaciones', 'true')
          if (correoNotificaciones.value?.trim()) localStorage.setItem('correoNotificaciones', correoNotificaciones.value.trim())
          else localStorage.removeItem('correoNotificaciones')
        }
      } else if (notificacionesHabilitadas) {
        borrarDatosGuardados()
      } else {
        localStorage.removeItem('nombreUsuario')
      }
    }

    watch(() => props.modelValue, (newVal) => {
      dialog.value = newVal
      if (newVal) aplicarEtiquetaInicial()
    }, { immediate: true })

    watch(dialog, (newVal) => {
      emit('update:modelValue', newVal)
    })

    watch(dialog, (isOpen) => {
      if (!isOpen) {
        return
      }

      const tipoIdDesdeRuta = getTipoIdDesdeRuta()
      if (tipoIdDesdeRuta && !incidencia.value.tipo_id) {
        incidencia.value.tipo_id = tipoIdDesdeRuta
      }

      aplicarEtiquetaInicial()
    })

    watch(() => props.ubicacionSeleccionada, (newUbicacion) => {
      if (newUbicacion.latitud && newUbicacion.longitud) {
        incidencia.value.latitud = newUbicacion.latitud
        incidencia.value.longitud = newUbicacion.longitud
        obtenerDireccion()
      }
    }, { immediate: true })

    watch(incidencia, (newValue) => {
      emit('actualizar-datos', newValue);
    }, { deep: true });

    watch([() => incidencia.value.tipo_id, () => incidencia.value.latitud, () => incidencia.value.longitud], 
      () => {
        verificarIncidenciasCercanas();
      }
    );

    watch(() => incidencia.value.imagenes, updatePreviewUrls, { deep: true })

    onMounted(() => {
      obtenerTiposIncidencias();

      // Verificar incidencias cercanas al cargar si los campos relevantes están rellenos
      if (incidencia.value.tipo_id && incidencia.value.latitud && incidencia.value.longitud) {
        verificarIncidenciasCercanas();
      }

      if (captchaEnabled && captchaContainer.value) {
        captchaWidget.value = new WidgetInstance(captchaContainer.value, {
          startMode: "auto",
          sitekey: friendlyCaptchaSitekey.value,
          doneCallback: (solution) => {
            captchaSolution.value = solution;
          },
          errorCallback: (err) => {
            console.error("Error al resolver el Captcha:", err);
          }
        });
      }

      verificarSoporteReconocimientoVoz()
      cargarNombreGuardado()
    })

    onUnmounted(() => {
      if (captchaWidget.value) {
        captchaWidget.value.destroy()
      }
      if (reconocimientoVoz) {
        reconocimientoVoz.stop()
      }
    })

    return {
      dialog,
      form,
      formValido,
      incidencia,
      tiposIncidencias,
      previewUrls,
      enviando,
      procesandoImagenes,
      direccion,
      cerrar,
      onFilesSelected,
      obtenerDireccion,
      obtenerUbicacion,
      enviarIncidencia,
      captchaContainer,
      captchaEnabled,
      smAndDown,
      xs,
      validarCoordenadas,
      seleccionarEnMapa,
      friendlyCaptchaSitekey,
      mostrarDialogoError,
      mensajeError,
      mostrarNotificacion,
      notificacionMensaje,
      notificacionTipo,
      notificacionAccion,
      reintentarEnvio,
      obteniendoUbicacion,
      incidenciasCercanas,
      mostrarDialogoIncidenciasCercanas,
      verificarIncidenciasCercanas,
      cerrarDialogoIncidenciasCercanas,
      abrirIncidenciaCercana,
      reconocimientoVozActivo,
      reconocimientoVozDisponible,
      activarReconocimientoVoz,
      recordarNombre,
      cambiarRecordar,
      notificacionesHabilitadas,
      recordatorioAdicionalHabilitado,
      recordatorioMunicipalHabilitado,
      correoNotificaciones,
      correoConsentido,
      correoEditado,
      mostrarPrivacidad,
      abrirPrivacidad,
      enlacePrivacidad,
      privacidadController,
      privacidadContact,
      privacidadAdditionalInfo,
      removeImage,
      cameraInput,
      fileInput,
      tomarFoto,
      abrirSelectorArchivos,
      onCameraCapture,
      aceptaLicencia,
      incidenciasUsuario,
      instruccionesRegistro,
    }
  }
}
</script>

<style scoped>

.frc-captcha {
  margin: 0.5em auto 1.5em auto;
}

.subtitle-text {
  color: grey;
  font-size: smaller;
  margin-bottom: 1.5em;
}

.licencia-text {
  margin-bottom: 0;
}

.aviso-formulario {
  color: #696969 !important;
  background-color: #f6f6f6 !important;
  padding: 14px 5px !important;
  line-height: 1 !important;
}

.mic-container {
  position: relative;
  width: 24px;
  height: 24px;
}

.pulsating::after {
  content: '';
  position: absolute;
  top: 50%;
  left: 50%;
  width: 45px;
  height: 45px;
  border-radius: 50%;
  background-color: rgba(var(--v-theme-primary), 0.3);
  transform: translate(-50%, -50%);
  animation: pulse 1.5s ease-out infinite;
  z-index: -1;
}

@keyframes pulse {
  0% {
    transform: translate(-50%, -50%) scale(0.5);
    opacity: 0;
  }
  50% {
    opacity: 0.9;
  }
  100% {
    transform: translate(-50%, -50%) scale(1.2);
    opacity: 0;
  }
}

.remove-image {
  position: absolute;
  top: 5px;
  right: 5px;
  background-color: rgba(0, 0, 0, 0.5) !important;
}

a {
  color: var(--v-primary-base);
  text-decoration: none;
}

a:hover {
  text-decoration: underline;
}

.mini-mapa-container {
  margin-top: 0 !important;
  border-bottom-left-radius: 4px;
  border-bottom-right-radius: 4px;
  overflow: hidden;
}

.descripcion-con-etiquetas :deep(.v-messages) {
  margin-top: 10px;
  padding-inline-start: 0;
}

</style>
