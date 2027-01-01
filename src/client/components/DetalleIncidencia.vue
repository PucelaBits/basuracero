<template>
  <v-dialog v-model="dialog" fullscreen hide-overlay transition="dialog-bottom-transition">
    <v-card class="detalle-incidencia">
      <div class="imagen-container">
        <v-carousel
          v-if="incidencia.imagenes && incidencia.imagenes.length > 0 && incidencia.estado !== 'spam'"
          :show-arrows="incidencia.imagenes.length > 1"
          hide-delimiter-background
          height="270"
          class="imagen-detalle custom-carousel"
          :hide-delimiters="incidencia.imagenes.length <= 1"
        >
          <v-carousel-item
            v-for="(imagen, index) in incidencia.imagenes"
            :key="index"
            :src="imagen.ruta_imagen"
            :alt="incidencia.tipo"
            cover
            @click="abrirImagenCompleta(index)"
          >
            <template v-slot:placeholder>
              <v-row class="fill-height ma-0" align="center" justify="center">
                <v-progress-circular indeterminate color="grey lighten-5"></v-progress-circular>
              </v-row>
            </template>
          </v-carousel-item>
        </v-carousel>
        <div v-else class="spam-placeholder d-flex align-center justify-center" style="height: 270px; background-color: #f5f5f5;">
          <div class="text-center">
            <v-icon x-large color="grey" class="mb-2">{{ incidencia.estado === 'spam' ? 'mdi-alert' : 'mdi-image-off' }}</v-icon>
            <div v-if="incidencia.estado === 'spam'" class="text-caption text--secondary">
              Contenido oculto por reportes de la comunidad
            </div>
          </div>
        </div>
        
        <!-- Pastillas de tipo y estado -->
        <div class="pastillas-container">
          <TipoLink
            class="popup-chip"
            :tipo-id="incidencia.tipo_id"
            :tipo="incidencia.tipo"
            :icono="incidenciaConIcono.icono"
            :max-length="30"
            @navigate="cerrarParaNavegacion"
          />
          <!-- Botón de favoritos -->
          <v-btn
            icon
            x-small
            class="favorite-btn"
            @click="toggleFavorite"
          >
            <v-icon small :color="isFavorite ? 'yellow darken-2' : 'grey lighten-1'">
              {{ isFavorite ? 'mdi-star' : 'mdi-star-outline' }}
            </v-icon>
          </v-btn>
        </div>
        
        <v-btn icon dark size="x-small" class="close-btn" @click="cerrar">
          <v-icon>mdi-arrow-left</v-icon>
        </v-btn>
        <v-btn
          v-if="canEditIncidents"
          icon
          :href="`/admin/incidencias/${incidencia.id}`"
          class="admin-edit-header-btn"
          aria-label="Editar incidencia"
          title="Editar incidencia"
        >
          <v-icon>mdi-pencil</v-icon>
        </v-btn>
      </div>

      <v-card-text class="flex-grow-1 overflow-y-auto pa-0">
        <v-container class="px-4 py-6">
          <v-card flat class="mb-6" v-if="incidencia.estado !== 'spam'">
            <v-card-text class="text-body-3">
              <HashtagText :text="incidencia.descripcion" @navigate="cerrarParaNavegacion" />
            </v-card-text>
          </v-card>

          <v-card flat class="mb-6" v-else>
            <v-card-text class="text-body-1 text-center">
              <v-icon large color="warning" class="mb-2">mdi-alert</v-icon>
              <p>Nuestra comunidad ha marcado esta incidencia como inadecuada o spam. Si cree que es un error, por favor <a href="https://t.me/basuracero" target="_blank">contacte con nosotros</a>.</p>
            </v-card-text>
          </v-card>

          <v-divider class="mb-3"></v-divider>

          <v-row align="center" class="text-caption text--secondary">
            <v-col cols="auto">
              <v-icon small class="mr-2">mdi-account</v-icon>
              {{ incidencia.nombre }}
            </v-col>
            <v-spacer></v-spacer>
            <v-col cols="auto">
              <v-icon small class="mr-2">mdi-calendar</v-icon>
              {{ formatDate(incidencia.fecha) }}
            </v-col>
          </v-row>

          <!-- Dirección -->
          <v-row v-if="incidencia.direccion_completa" align="center" class="mt-2">
            <v-col cols="12">
              <a :href="geoLink" target="_blank" rel="noopener noreferrer" @click="clickGeoLink" class="text-decoration-none">
                <div class="d-flex align-center text-caption">
                  <v-icon small class="mr-2">mdi-map-marker</v-icon>
                  <span>{{ incidencia.direccion_completa.road || incidencia.direccion_completa.neighbourhood || incidencia.direccion_completa.suburb }}{{ incidencia.direccion_completa.house_number ? ` ${incidencia.direccion_completa.house_number}` : '' }}, {{ incidencia.direccion_completa.city || incidencia.direccion_completa.town || incidencia.direccion_completa.hamlet || incidencia.direccion_completa.village }}</span>
                  <v-icon class="ml-1" style="font-size: 25px;">mdi-directions</v-icon>
                </div>
              </a>
            </v-col>
          </v-row>

          <!-- Estado -->
          <v-row v-if="incidencia.estado === 'solucionada'" align="center" class="mt-1">
            <v-col cols="auto">
              <div class="d-flex align-center text-caption">
                <v-icon color="success" small class="mr-2">mdi-check-circle</v-icon>
                <span>{{ textoEstadoSolucionado }}</span>
              </div>
            </v-col>
          </v-row>
          <v-row v-if="incidencia.estado === 'solucionada'" align="center" class="mt-1">
            <v-col cols="auto">
              <div class="d-flex align-center text-caption">
                <v-icon color="success" small class="mr-2">mdi-calendar-check</v-icon>
                <span>{{ formatDate(incidencia.fecha_solucion) }}</span>
              </div>
            </v-col>
          </v-row>
          <v-row v-if="incidencia.ultima_comprobacion_pendiente && incidencia.estado !== 'spam'" align="center" class="mt-1">
            <v-col cols="auto">
              <div class="d-flex align-center text-caption text--secondary">
                <v-icon small class="mr-2">mdi-clock-outline</v-icon>
                <span>Se ha indicado que sigue pendiente {{ formatDate(incidencia.ultima_comprobacion_pendiente) }}</span>
              </div>
            </v-col>
          </v-row>
          <v-row v-if="incidencia.reportes_solucion > 0 && incidencia.estado !== 'spam'" align="center" class="mt-1">
            <v-col cols="auto">
              <div class="d-flex align-center text-caption">
                <v-icon small class="mr-2">mdi-account-group</v-icon>
                <span>{{ incidencia.reportes_solucion === 1 ? `1 persona ha indicado que está ${textoEstadoSolucionado.toLowerCase()}` : `${incidencia.reportes_solucion} personas han indicado que está ${textoEstadoSolucionado.toLowerCase()}` }}</span>
              </div>
            </v-col>
          </v-row>
          <v-row v-if="incidencia.estado !== 'spam'" align="center" class="mt-1">
            <v-col cols="auto">
              <div class="d-flex align-center text-caption cursor-pointer report-spam-btn" @click="mostrarDialogoReporteInadecuado = true">
                <v-icon small class="mr-2" color="grey">mdi-alert-circle</v-icon>
                <span>Avisar de contenido inadecuado o spam</span>
              </div>
            </v-col>
          </v-row>
          <v-row v-if="incidencia.reportes_inadecuado > 0" align="center" class="mt-1">
            <v-col cols="auto">
              <div class="d-flex align-center text-caption">
                <v-icon small class="mr-2">mdi-alert</v-icon>
                <span>{{ incidencia.reportes_inadecuado === 1 ? '1 persona ha marcado este contenido como inadecuado' : `${incidencia.reportes_inadecuado} personas han marcado este contenido como inadecuado` }}</span>
              </div>
            </v-col>
          </v-row>
          <v-row v-if="incidencia.avisos_externos > 0 && incidencia.estado !== 'spam'" align="center" class="mt-1">
            <v-col cols="auto">
              <div class="d-flex align-center text-caption text--secondary">
                <v-icon small class="mr-2">mdi-account-group-outline</v-icon>
                <span>{{ whatsAppShare.reportCountText(incidencia.avisos_externos) }}</span>
              </div>
            </v-col>
          </v-row>

          <!-- Mapa -->
          <div class="mapa-container mt-4">
            <div id="mapa-detalle" class="mapa-detalle"></div>
          </div>

          <v-row class="mt-4">
            <v-col cols="12" class="text-center">
              <p class="text-caption">Todo el contenido está bajo licencia <a href="https://creativecommons.org/licenses/by-sa/4.0/" target="_blank" rel="noopener noreferrer" style="text-decoration: underline;">CC BY-SA 4.0</a></p>
            </v-col>
          </v-row>
        </v-container>
      </v-card-text>

      <v-card-actions v-if="incidencia.estado !== 'spam'" class="flex-column" id="botones-detalle">
        <v-row class="mb-0">
          <v-col v-if="incidencia.estado === 'activa'" cols="auto" class="pt-2 pb-1">
            <v-btn
              @click="abrirConfirmacionSolucion"
              :loading="reportando"
              :disabled="reportando"
              color="success"
            >
              <v-icon left class="mr-1">mdi-check-circle</v-icon>
              <span>{{ reportando ? 'Procesando...' : textoBotonResolver }}</span>
            </v-btn>
          </v-col>
          <v-col cols="auto" class="pt-2 pb-1">
            <v-btn
              @click="compartir"
              color="info"
            >
              <v-icon left>mdi-share</v-icon>
              <span>Compartir</span>
            </v-btn>
          </v-col>
        </v-row>
        <v-btn
          @click="mostrarDialogoWhatsApp = true"
          v-if="showWhatsAppButton"
          color="primary"
          class="w-100 whatsapp-report-button"
        >
          <v-icon size="20" class="whatsapp-action-icon">mdi-whatsapp</v-icon>
          <span>{{ whatsAppShare.buttonText }}</span>
          <span
            v-if="incidencia.avisos_externos > 0"
            class="whatsapp-report-count"
            :aria-label="whatsAppShare.reportCountText(incidencia.avisos_externos)"
          >
            <v-icon size="20">mdi-account-group-outline</v-icon>
            <span>{{ incidencia.avisos_externos }}</span>
          </span>
        </v-btn>
        <div v-if="puedeConfirmarAvisoMunicipal" class="mt-2 text-center" style="width:100%">
          <v-btn v-if="!avisoMunicipalConfirmado" variant="text" size="small" color="primary" :loading="confirmandoAvisoMunicipal" :disabled="confirmandoAvisoMunicipal" @click="confirmarAvisoMunicipal">Ya he avisado</v-btn>
          <span v-else role="status" class="text-caption text-medium-emphasis">Aviso confirmado por ti</span>
        </div>
        <v-btn v-if="puedeConsentirAdicional && !consentimientoAdicionalSolicitado" variant="text" size="small" class="mt-2" @click="mostrarConsentimientoAdicional = true">Recibir un recordatorio adicional</v-btn>
      </v-card-actions>
      <v-dialog v-model="mostrarConsentimientoAdicional" max-width="400">
        <v-card>
          <v-card-title class="text-wrap">Recordatorio adicional</v-card-title>
          <v-card-text>Si sigue pendiente, puedes recibir un único recordatorio adicional, al menos {{ recordatorioAdicionalDias }} días después del primero. Solo si tienes avisos activos para esta incidencia. Puedes cancelar los avisos o eliminar tu correo desde cada mensaje.</v-card-text>
          <v-card-actions>
            <v-btn variant="text" @click="mostrarConsentimientoAdicional = false">Cancelar</v-btn>
            <v-spacer />
            <v-btn color="primary" :loading="consentimientoAdicionalEnCurso" :disabled="consentimientoAdicionalEnCurso" @click="consentirAdicional">Autorizar</v-btn>
          </v-card-actions>
        </v-card>
      </v-dialog>

      <v-dialog v-model="mostrarDialogoExito" max-width="400">
        <v-card>
          <v-card-text class="text-center pa-4">
            <v-icon color="success" size="64" class="mb-4">mdi-check-circle</v-icon>
            <h2 class="text-h5 mb-4">Registro creado</h2>
            <p class="mb-4"><v-icon left>mdi-share</v-icon><strong>Compartelo</strong> con tus vecinos en redes sociales o grupos de chat</p>
            <p v-if="whatsAppShare.isEnabled.value" class="mt-4">
              <v-icon left>mdi-whatsapp</v-icon>
              No olvides usar el botón <strong>{{ whatsAppShare.buttonText }}</strong> para que se registre oficialmente, anima a tus vecinos a que lo hagan también
            </p>
            <p class="mt-4">Cuando se haya {{ textoEstadoSolucionado.toLowerCase() }} vuelve e indicalo con <v-icon left>mdi-check-circle</v-icon> <strong>{{ textoBotonResolver }}</strong></p>
            <p class="mt-4">Fácil y rápido, usa los botones de parte inferior</p>
            <p v-if="notificationStatus === 'queued'" class="mt-4 text-caption">Te avisaremos por correo solo si hay novedades o si sigue pendiente.</p>
            <p v-else-if="notificationStatus === 'failed'" class="mt-4 text-caption">El aviso se ha publicado, pero no se ha podido activar el correo.</p>
          </v-card-text>
          <v-card-actions>
            <v-spacer></v-spacer>
            <v-btn color="primary" @click="cerrarDialogoExito">Entendido</v-btn>
          </v-card-actions>
        </v-card>
      </v-dialog>
    </v-card>

    <v-dialog v-model="mostrarDialogoConfirmacion" max-width="500px">
      <v-card>
        <v-card-title class="headline">Confirmar</v-card-title>
        <v-card-text>
          ¿Has verificado presencialmente que ha sido {{ textoEstadoSolucionado.toLowerCase() }}?
          <v-text-field
            v-model="nombreUsuario"
            label="Tu nombre o apodo"
            :rules="[v => !!v || 'El nombre o apodo es necesario']"
            required
            class="mt-4"
          ></v-text-field>
          <div v-if="captchaEnabled" ref="captchaContainer" class="frc-captcha mt-0" :data-sitekey="friendlyCaptchaSiteKey" data-lang="es"></div>
          <div class="subtitle-text">Se guardará una versión anonimizada de tu IP para evitar abusos</div>
        </v-card-text>
        <v-card-actions>
          <v-spacer></v-spacer>
          <v-btn color="green darken-1" text @click="confirmarSolucion" :disabled="!nombreUsuario">Sí</v-btn>
          <v-btn color="red darken-1" text @click="cancelarConfirmacion">No</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>

    <v-dialog v-model="mostrarDialogoAdvertencia" max-width="400px">
      <v-card>
        <v-card-title class="headline">Advertencia</v-card-title>
        <v-card-text>
          Sólo puedes marcarlo como {{ textoEstadoSolucionado.toLowerCase() }} si lo has comprobado presencialmente
        </v-card-text>
        <v-card-actions>
          <v-spacer></v-spacer>
          <v-btn color="primary" text @click="mostrarDialogoAdvertencia = false">
            Entendido
          </v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>

    <!-- Diálogo flotante para la imagen a pantalla completa -->
    <v-dialog v-model="dialogImagen" fullscreen>
      <v-card flat class="transparent">
        <v-carousel
          v-if="incidencia.imagenes && incidencia.imagenes.length > 0"
          :value="imagenSeleccionadaIndex"
          height="100vh"
          hide-delimiter-background
          :show-arrows="incidencia.imagenes.length > 1"
        >
          <v-carousel-item
            v-for="(imagen, i) in incidencia.imagenes"
            :key="i"
            :src="imagen.ruta_imagen"
            contain
            @click="dialogImagen = false"
          >
            <template v-slot:placeholder>
              <v-row class="fill-height ma-0" align="center" justify="center">
                <v-progress-circular indeterminate color="grey lighten-5"></v-progress-circular>
              </v-row>
            </template>
          </v-carousel-item>
        </v-carousel>
        <v-btn
          icon
          dark
          class="close-fullscreen-btn"
          @click="dialogImagen = false"
        >
          <v-icon>mdi-close</v-icon>
        </v-btn>
      </v-card>
    </v-dialog>

    <v-dialog 
      v-if="whatsAppShare.isEnabled.value"
      v-model="mostrarDialogoWhatsApp" 
      max-width="500px"
    >
      <v-card>
        <v-card-title class="whatsapp-dialog-title headline text-wrap">
          <v-icon left>mdi-whatsapp</v-icon>
          {{ whatsAppShare.detailDialogTitle }}
        </v-card-title>
        <v-card-text>
          <ol v-if="whatsAppShare.requiresActivation.value" class="pl-5 mb-2">
            <li v-for="(step, index) in whatsAppShare.activationSteps.value" :key="index" class="mb-2">{{ step }}</li>
          </ol>
          <template v-else>
            {{ whatsAppShare.dialogText }}
            <br>
            <br><span class="subtitle-text"><strong>Nota:</strong> {{ whatsAppShare.dialogNote }}</span>
          </template>
          <v-checkbox
            v-model="añadirAFavoritas"
            label="Añadir a mis favoritas"
            class="mt-2 mb-4"
            :value="true"
          ></v-checkbox>
        </v-card-text>
        <v-card-actions class="whatsapp-dialog-actions flex-wrap justify-end">
          <v-btn color="primary" text @click="enviarWhatsAppYFavoritos">Abrir WhatsApp</v-btn>
          <v-btn color="error" text @click="mostrarDialogoWhatsApp = false">Cancelar</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>

    <!-- Nuevo diálogo para mostrar errores -->
    <v-dialog v-model="mostrarDialogoError" max-width="400px">
      <v-card>
        <v-card-title class="headline">Error</v-card-title>
        <v-card-text>
          {{ mensajeError }}
        </v-card-text>
        <v-card-actions>
          <v-spacer></v-spacer>
          <v-btn color="primary" text @click="mostrarDialogoError = false">
            Entendido
          </v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>

    <v-dialog v-model="mostrarDialogoReporteInadecuado" max-width="500px">
      <v-card>
        <v-card-title class="headline">Marcar como contenido inadecuado</v-card-title>
        <v-card-text>
          ¿Estás seguro de que quieres marcar este contenido como inadecuado o spam?
          <div v-if="captchaEnabled" ref="captchaContainerInadecuado" class="frc-captcha" :data-sitekey="friendlyCaptchaSiteKey" data-lang="es"></div>
          <div class="subtitle-text">Se guardará una versión anonimizada de tu IP para evitar abusos</div>
        </v-card-text>
        <v-card-actions>
          <v-spacer></v-spacer>
          <v-btn color="red darken-1" text @click="reportarContenidoInadecuado">Sí, informar</v-btn>
          <v-btn color="green darken-1" text @click="mostrarDialogoReporteInadecuado = false">Cancelar</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>
    <v-snackbar
      v-model="snackbar"
      :timeout="2000"
      color="success"
      bottom
    >
      {{ snackbarText }}
    </v-snackbar>
  </v-dialog>
</template>

<script>
import { ref, watch, onMounted, onUnmounted, nextTick, computed } from 'vue';
import { useRouter, useRoute } from 'vue-router';
import { useResolverIncidencia } from '@/composables/useResolverIncidencia';

import axios from 'axios';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { WidgetInstance } from 'friendly-challenge';
import { enviarEventoMatomo } from '../utils/analytics';
import { useFavoritosStore } from '../store/favoritosStore';
import { useHead } from '@unhead/vue';
import { useWhatsAppShare } from '../composables/useWhatsAppShare';
import TipoLink from './TipoLink.vue';
import HashtagText from './HashtagText.vue';
import { getRuntimeConfig, manualConsentSnapshot } from '../utils/runtimeConfig';
import { getCartoTileUrl } from '../utils/mapTiles';

const TIPOS_INCIDENCIAS_INICIALES = JSON.parse(import.meta.env.VITE_TIPOS_INCIDENCIAS_INICIALES || '[]')

export default {
  name: 'DetalleIncidencia',
  components: {
    TipoLink,
    HashtagText
  },
  props: {
    incidencia: {
      type: Object,
      required: true
    },
    modelValue: {
      type: Boolean,
      default: false
    }
  },
  emits: ['update:modelValue', 'cerrar'],
  setup(props, { emit }) {
    const runtimeConfig = getRuntimeConfig();
    const appName = runtimeConfig.APP_NAME;
    const router = useRouter();
    const route = useRoute();
    const dialog = ref(props.modelValue);
    const mostrarDialogoConfirmacion = ref(false);
    const rondaConfirmacion = ref(null);
    const mostrarDialogoAdvertencia = ref(false);
    const dialogImagen = ref(false);
    const captchaSolution = ref(null);
    const captchaContainer = ref(null);
    const captchaWidget = ref(null);
    const mostrarDialogoWhatsApp = ref(false);
    const mostrarDialogoError = ref(false);
    const isComponentMounted = ref(true);
    const mostrarDialogoReporteInadecuado = ref(false);
    const captchaContainerInadecuado = ref(null);
    const captchaSolutionInadecuado = ref(null);
    const captchaWidgetInadecuado = ref(null);
    const mostrarDialogoExito = ref(false);
    const notificationStatus = computed(() => (runtimeConfig.NOTIFICATIONS_ENABLED === true || runtimeConfig.NOTIFICATIONS_ENABLED === 'true') ? route.query.notificationStatus : undefined);
    const mostrarConsentimientoAdicional = ref(false);
    const confirmandoAvisoMunicipal = ref(false);
    const avisoMunicipalConfirmado = ref(false);
    const puedeConfirmarAvisoMunicipal = computed(() =>
      (runtimeConfig.NOTIFICATIONS_MUNICIPAL_REMINDER_ENABLED === true || runtimeConfig.NOTIFICATIONS_MUNICIPAL_REMINDER_ENABLED === 'true') &&
      runtimeConfig.NOTIFICATIONS_MUNICIPAL_CONSENT_VERSION === 'v6-municipal-24h' &&
      (runtimeConfig.WHATSAPP_SHARE_ENABLED === true || runtimeConfig.WHATSAPP_SHARE_ENABLED === 'true') &&
      props.incidencia?.estado === 'activa' && Boolean(localStorage.getItem(`incidencia_${props.incidencia.id}`))
    );
    const confirmarAvisoMunicipal = async () => {
      if (!puedeConfirmarAvisoMunicipal.value || confirmandoAvisoMunicipal.value || avisoMunicipalConfirmado.value) return;
      const id = Number(props.incidencia.id);
      confirmandoAvisoMunicipal.value = true;
      try {
        const { data } = await axios.post('/api/notificaciones/ayuntamiento/autor', { incidenciaId: id, codigoUnico: localStorage.getItem(`incidencia_${id}`) });
        if (data?.ok !== true || data.incidenciaId !== id || data.acknowledged !== true) throw Error('confirmation');
        if (Number(props.incidencia.id) === id && isComponentMounted.value) { avisoMunicipalConfirmado.value = true; snackbarText.value = 'Gracias. Hemos registrado que ya has avisado.'; }
      } catch (_) { snackbarText.value = 'No se ha podido confirmar ahora. Vuelve a intentarlo.'; }
      finally { confirmandoAvisoMunicipal.value = false; if (isComponentMounted.value) snackbar.value = true; }
    };
    watch(() => props.incidencia?.id, () => { avisoMunicipalConfirmado.value = false; });
    const consentimientoAdicionalEnCurso = ref(false);
    const consentimientoAdicionalSolicitado = ref(false);
    const consentimientoAdicional = manualConsentSnapshot(runtimeConfig);
    const recordatorioAdicionalDias = consentimientoAdicional?.days;
    const puedeConsentirAdicional = computed(() =>
      Boolean(consentimientoAdicional) &&
      props.incidencia?.estado === 'activa' && Boolean(localStorage.getItem(`incidencia_${props.incidencia.id}`))
    );
    watch(() => props.incidencia?.id, () => { consentimientoAdicionalSolicitado.value = false; mostrarConsentimientoAdicional.value = false; });
    const consentirAdicional = async () => {
      if (!puedeConsentirAdicional.value || consentimientoAdicionalEnCurso.value) return;
      consentimientoAdicionalEnCurso.value = true;
      try {
        await axios.post('/api/notificaciones/consentir-adicional', {
          incidenciaId: props.incidencia.id,
          codigoUnico: localStorage.getItem(`incidencia_${props.incidencia.id}`),
          consent: true,
          policyVersion: consentimientoAdicional.version
        });
        consentimientoAdicionalSolicitado.value = true;
        mostrarConsentimientoAdicional.value = false;
        snackbarText.value = 'Preferencia registrada si tus avisos siguen activos.';
      } catch (_) {
        snackbarText.value = 'No se ha podido registrar la preferencia. Inténtalo más tarde.';
      } finally {
        consentimientoAdicionalEnCurso.value = false;
        snackbar.value = true;
      }
    };
    const imagenSeleccionadaIndex = ref(0);
    const snackbar = ref(false);
    const snackbarText = ref('');
    const añadirAFavoritas = ref(true);
    const canEditIncidents = ref(false);

    const captchaEnabled = runtimeConfig.FRIENDLYCAPTCHA_ENABLED === 'true';

    const friendlyCaptchaSiteKey = runtimeConfig.FRIENDLYCAPTCHA_SITEKEY;

    const isIOS = computed(() => {
      return /iPad|iPhone|iPod/.test(navigator.userAgent) && !window.MSStream;
    });

    const isDesktop = computed(() => {
      return !(/Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent));
    });

    const geoLink = computed(() => {
      if (props.incidencia.latitud && props.incidencia.longitud) {
        if (isDesktop.value) {
          return `https://geohack.toolforge.org/geohack.php?params=${props.incidencia.latitud}_N_${Math.abs(props.incidencia.longitud)}_${props.incidencia.longitud < 0 ? 'W' : 'E'}_type:landmark`;
        } else if (isIOS.value) {
          return `https://maps.apple.com/?q=${props.incidencia.latitud},${props.incidencia.longitud}`;
        } else {
          return `geo:${props.incidencia.latitud},${props.incidencia.longitud}?q=${props.incidencia.latitud},${props.incidencia.longitud}`;
        }
      }
      return '#';
    });

    const clickGeoLink = () => {
      enviarEventoMatomo('Incidencia', 'Clic en ruta', `ID: ${props.incidencia.id}`);
    };

    const cerrar = () => {
      dialog.value = false;
      emit('cerrar');
    };

    const cerrarParaNavegacion = () => {
      dialog.value = false;
    };

    watch(() => props.modelValue, (newValue) => {
      dialog.value = newValue;
    });

    watch(dialog, (newValue) => {
      emit('update:modelValue', newValue);
      if (!newValue) {
        dialog.value = false;
      }
    });

    watch(mostrarDialogoConfirmacion, async (newValue) => {
      if (newValue) {
        await nextTick(); // Esperar a que el DOM se actualice
        if (captchaEnabled && captchaContainer.value) {
          console.log('Inicializando captcha...');
          captchaWidget.value = new WidgetInstance(captchaContainer.value, {
            sitekey: friendlyCaptchaSiteKey,
            doneCallback: (solution) => {
              captchaSolution.value = solution;
            },
            errorCallback: (err) => {
              console.error("Error al resolver el Captcha:", err);
            }
          });
        } else {
          console.error('Contenedor del captcha no encontrado');
        }
      }
    });

    const abrirImagenCompleta = (index) => {
      imagenSeleccionadaIndex.value = index;
      dialogImagen.value = true;
    };

    const formatDate = (dateString) => {
      const date = new Date(dateString);
      const options = { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' };
      return date.toLocaleDateString('es-ES', options).replace(',', '');
    };

    const { reportando, mensajeError, resolverIncidencia } = useResolverIncidencia();

    const nombreUsuario = ref('');

    const validarNombre = (nombre) => {
      if (!nombre || typeof nombre !== 'string') {
        return 'El nombre es requerido y debe ser una cadena de texto';
      }
      const nombreTrimmed = nombre.trim();
      if (nombreTrimmed.length === 0 || nombreTrimmed.length > 20) {
        return 'El nombre debe tener entre 1 y 20 caracteres';
      }
      if (!/^[a-zA-Z0-9áéíóúÁÉÍÓÚñÑ\s]+$/.test(nombreTrimmed)) {
        return 'El nombre solo puede contener letras, números y espacios';
      }
      return null; // null significa que no hay error
    };

    const cargarNombreGuardado = () => {
      const nombreGuardado = localStorage.getItem('nombreUsuario');
      if (nombreGuardado) {
        nombreUsuario.value = nombreGuardado;
      }
    };

    const guardarNombre = () => {
      if (nombreUsuario.value) {
        localStorage.setItem('nombreUsuario', nombreUsuario.value);
      }
    };

    const abrirConfirmacionSolucion = () => {
      rondaConfirmacion.value = props.incidencia.ronda_resolucion ?? undefined;
      mostrarDialogoConfirmacion.value = true;
    };

    const confirmarSolucion = async () => {
      if (captchaEnabled && !captchaSolution.value) {
        mostrarError('Por favor, completa el captcha.');
        return;
      }

      const errorNombre = validarNombre(nombreUsuario.value);
      if (errorNombre) {
        mostrarError(errorNombre);
        return;
      }

      guardarNombre();
      mostrarDialogoConfirmacion.value = false;
      try {
        const codigoUnico = localStorage.getItem(`incidencia_${props.incidencia.id}`);
        const resultado = await resolverIncidencia(props.incidencia.id, captchaSolution.value, codigoUnico, nombreUsuario.value, rondaConfirmacion.value);
        if (isComponentMounted.value) {
          if (resultado.solucionada) {
            props.incidencia.estado = 'solucionada';
            props.incidencia.fecha_solucion = new Date().toISOString();
            snackbarText.value = resultado.esAutor ? `Incidencia marcada como ${textoEstadoSolucionado.value.toLowerCase()}` : `Se añadió tu voto de ${textoEstadoSolucionado.value.toLowerCase()}`;
          } else {
            props.incidencia.reportes_solucion = resultado.reportes_solucion;
            snackbarText.value = `Se añadió tu voto de ${textoEstadoSolucionado.value.toLowerCase()}`;
          }
          snackbar.value = true;
        }
      } catch (error) {
        if (isComponentMounted.value) {
          if (error.incidenciaActualizada) Object.assign(props.incidencia, error.incidenciaActualizada);
          mostrarError(error.response?.data?.error || `Error al marcar como ${textoEstadoSolucionado.value.toLowerCase()}`);
        }
      } finally {
        if (captchaWidget.value) {
          captchaWidget.value.reset();
        }
      }
    };

    const cancelarConfirmacion = () => {
      mostrarDialogoConfirmacion.value = false;
      mostrarDialogoAdvertencia.value = true;
    };

    const truncateText = (text, maxLength) => {
      if (text.length <= maxLength) return text;
      return text.slice(0, maxLength) + '...';
    };

    const map = ref(null);

    const detalleDireccion = computed(() => {
      const direccionBase = `${props.incidencia.direccion_completa?.road || props.incidencia.direccion_completa?.neighbourhood || props.incidencia.direccion_completa?.suburb || ''}${props.incidencia.direccion_completa?.house_number ? ` ${props.incidencia.direccion_completa.house_number}` : ''}`.trim();
      const municipio = props.incidencia.direccion_completa?.city || props.incidencia.direccion_completa?.town || props.incidencia.direccion_completa?.hamlet || props.incidencia.direccion_completa?.village || '';
      return [direccionBase, municipio].filter(Boolean).join(', ');
    });
    const detalleTitle = computed(() => {
      return detalleDireccion.value
        ? `${props.incidencia.tipo} en ${detalleDireccion.value} | ${appName}`
        : `${props.incidencia.tipo} | ${appName}`;
    });
    const detalleDescription = computed(() => {
      return props.incidencia.descripcion || `Detalles de la incidencia en ${appName}`;
    });
    const detalleImageUrl = computed(() => {
      const imageSource = props.incidencia.imagenes?.[0]?.ruta_imagen || props.incidencia.imagen || '';
      if (!imageSource) return '';
      try {
        return new URL(imageSource, window.location.origin).href;
      } catch {
        return imageSource;
      }
    });
    const detalleCanonicalUrl = computed(() => window.location.href);

    useHead(() => ({
      title: detalleTitle.value,
      meta: [
        { name: 'description', content: detalleDescription.value },
        { property: 'og:type', content: 'website' },
        { property: 'og:url', content: detalleCanonicalUrl.value },
        { property: 'og:title', content: detalleTitle.value },
        { property: 'og:description', content: detalleDescription.value },
        { property: 'og:image', content: detalleImageUrl.value },
        { property: 'og:image:alt', content: `Imagen de la incidencia ${props.incidencia.id}` },
        { property: 'og:site_name', content: appName },
        { name: 'twitter:card', content: 'summary_large_image' },
        { name: 'twitter:url', content: detalleCanonicalUrl.value },
        { name: 'twitter:title', content: detalleTitle.value },
        { name: 'twitter:description', content: detalleDescription.value },
        { name: 'twitter:image', content: detalleImageUrl.value },
        { name: 'twitter:image:alt', content: `Imagen de la incidencia ${props.incidencia.id}` },
        { name: 'apple-mobile-web-app-title', content: detalleTitle.value },
        { name: 'application-name', content: detalleTitle.value },
        { property: 'og:image:width', content: '1200' },
        { property: 'og:image:height', content: '630' },
        { property: 'og:image:secure_url', content: detalleImageUrl.value },
        { name: 'pinterest:media', content: detalleImageUrl.value },
        { name: 'pinterest:description', content: detalleDescription.value },
      ],
      link: [
        { rel: 'canonical', href: detalleCanonicalUrl.value }
      ]
    }));

    const cerrarDialogoExito = () => {
      mostrarDialogoExito.value = false;
      router.replace({ 
        name: route.name, 
        params: route.params,
        query: {} 
      });
    };

    const { favoritos, añadirFavorito, quitarFavorito, esFavorito } = useFavoritosStore();

    const isFavorite = computed(() => esFavorito(props.incidencia.id));

    const toggleFavorite = () => {
      if (isFavorite.value) {
        quitarFavorito(props.incidencia.id);
        snackbarText.value = 'Eliminada de favoritos';
      } else {
        añadirFavorito(props.incidencia.id);
        snackbarText.value = 'Añadida a favoritos';
      }

      // Mostrar el snackbar
      snackbar.value = true;

      // Enviar evento de Matomo
      enviarEventoMatomo('Incidencia', isFavorite.value ? 'Añadir a favoritos' : 'Quitar de favoritos', `ID: ${props.incidencia.id}`);
    };

    const comprobarSesionAdmin = async () => {
      try {
        const response = await axios.get('/admin/session-status', { withCredentials: true });
        if (isComponentMounted.value) {
          canEditIncidents.value = response.data?.canEditIncidents === true;
        }
      } catch (_error) {
        canEditIncidents.value = false;
      }
    };

    onMounted(() => {
      comprobarSesionAdmin();

      if (props.incidencia.latitud && props.incidencia.longitud) {
        map.value = L.map('mapa-detalle', {
          dragging: false,
          touchZoom: true,
          scrollWheelZoom: false,
          doubleClickZoom: true,
          boxZoom: false,
          tap: false
        }).setView([props.incidencia.latitud, props.incidencia.longitud], 15);

        L.tileLayer(getCartoTileUrl(), {
          attribution: '© OpenStreetMap contributors © CARTO',
          maxZoom: 19
        }).addTo(map.value);
        
        L.marker([props.incidencia.latitud, props.incidencia.longitud], {
          icon: L.divIcon({
            className: 'custom-div-icon',
            html: "<div style='background-color:#c30b82;' class='marker-pin'></div>",
            iconSize: [30, 42],
            iconAnchor: [15, 42]
          })
        }).addTo(map.value);
      }

      if (route.query.mostrarDialogoExito === 'true') {
        mostrarDialogoExito.value = true;
      }

      // Comprobar si la incidencia está en favoritos
      const favorites = JSON.parse(localStorage.getItem('favoriteIncidencias') || '[]');
      if (!isFavorite.value && favorites.includes(props.incidencia.id)) {
        snackbarText.value = 'Añadida a favoritos';
      }

      cargarNombreGuardado();
      if (route.query.avisarAyuntamiento === '1' && Number(route.params.id) === Number(props.incidencia.id)) {
        const query = { ...route.query }; delete query.avisarAyuntamiento; router.replace({ query });
        if (props.incidencia.estado === 'activa' && whatsAppShare.isEnabled.value) mostrarDialogoWhatsApp.value = true;
      }
      if (route.query.confirmarSolucion === 'true' && Number(route.params.id) === Number(props.incidencia.id)) {
        const query = { ...route.query }
        delete query.confirmarSolucion
        router.replace({ query })
        if (props.incidencia.estado === 'activa') abrirConfirmacionSolucion()
      }
    });

    onUnmounted(() => {
      isComponentMounted.value = false;
      if (captchaWidget.value) {
        captchaWidget.value.reset();
        captchaWidget.value = null;
      }
    });

    const compartir = () => {
      const tipoIncidencia = props.incidencia.tipo;
      const direccionCorta = `${props.incidencia.direccion_completa.road || props.incidencia.direccion_completa.neighbourhood || props.incidencia.direccion_completa.suburb}${props.incidencia.direccion_completa.house_number ? ` ${props.incidencia.direccion_completa.house_number}` : ''}, ${props.incidencia.direccion_completa.city || props.incidencia.direccion_completa.town || props.incidencia.direccion_completa.hamlet || props.incidencia.direccion_completa.village}`;
      const textoCompartir = `${tipoIncidencia} en ${direccionCorta}`.trim();
      const urlCompartir = window.location.href;
      const textoCompleto = `${textoCompartir}\n\n${urlCompartir}`;

      if (navigator.share) {
        enviarEventoMatomo('Incidencia', 'Compartir', `ID: ${props.incidencia.id}`);
        navigator.share({
          title: appName,
          text: textoCompartir,
          url: urlCompartir
        }).catch((error) => {
          console.error('Error al compartir:', error);
          copiarAlPortapapeles(textoCompleto);
        });
      } else {
        copiarAlPortapapeles(textoCompleto);
      }
    };

    const copiarAlPortapapeles = async (texto) => {
      try {
        await navigator.clipboard.writeText(texto);
        snackbarText.value = 'Copiado al portapapeles';
        snackbar.value = true;
        enviarEventoMatomo('Incidencia', 'Compartir', `ID: ${props.incidencia.id}`);
      } catch (err) {
        // Fallback para navegadores más antiguos
        const textarea = document.createElement('textarea');
        textarea.value = texto;
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        try {
          document.execCommand('copy');
          snackbarText.value = 'Copiado al portapapeles';
          snackbar.value = true;
          enviarEventoMatomo('Incidencia', 'Compartir', `ID: ${props.incidencia.id}`);
        } catch (err) {
          snackbarText.value = 'No se pudo copiar al portapapeles';
          snackbar.value = true;
          console.error('Error al copiar:', err);
        }
        document.body.removeChild(textarea);
      }
    };

    const whatsAppShare = useWhatsAppShare();

    // Crear un computed para la visibilidad del botón
    const showWhatsAppButton = computed(() => {
      const shouldShow = whatsAppShare.isEnabled.value && props.incidencia.estado === 'activa';
      return shouldShow;
    });

    const handleEnviarWhatsApp = () => {
      console.log('handleEnviarWhatsApp called');
      whatsAppShare.enviarWhatsApp(props.incidencia);
      mostrarDialogoWhatsApp.value = false;
    };

    const mostrarError = (mensaje) => {
      mensajeError.value = mensaje;
      mostrarDialogoError.value = true;
    };

    const reportarContenidoInadecuado = async () => {
      if (captchaEnabled && !captchaSolutionInadecuado.value) {
        mostrarError('Por favor, completa el captcha.');
        return;
      }

      mostrarDialogoReporteInadecuado.value = false;
      try {
        const response = await axios.post(`/api/incidencias/${props.incidencia.id}/inadecuado`, {
          'frc-captcha-solution': captchaSolutionInadecuado.value
        });
        if (isComponentMounted.value) {
          props.incidencia.reportes_inadecuado = response.data.reportes;
          if (response.data.reportes >= 3) {
            props.incidencia.estado = 'spam';
          }
          enviarEventoMatomo('Incidencia', 'Marcar como spam', `ID: ${props.incidencia.id}`);
        }
      } catch (error) {
        console.error('Error al marcar contenido inadecuado:', error);
        if (isComponentMounted.value) {
          mostrarError(error.response?.data?.error || 'Error al marcar contenido inadecuado');
        }
      }
    };

    watch(mostrarDialogoReporteInadecuado, async (newValue) => {
      if (newValue) {
        await nextTick();
        if (captchaEnabled && captchaContainerInadecuado.value) {
          console.log('Inicializando captcha para reporte inadecuado...');
          captchaWidgetInadecuado.value = new WidgetInstance(captchaContainerInadecuado.value, {
            sitekey: friendlyCaptchaSiteKey,
            doneCallback: (solution) => {
              captchaSolutionInadecuado.value = solution;
            },
            errorCallback: (err) => {
              console.error("Error al resolver el Captcha para reporte inadecuado:", err);
            }
          });
        } else {
          console.error('Contenedor del captcha para reporte inadecuado no encontrado');
        }
      }
    });

    const enviarWhatsAppYFavoritos = () => {
      handleEnviarWhatsApp();
      if (añadirAFavoritas.value && !isFavorite.value) {
        toggleFavorite();
      }
    };

    const incidenciaConIcono = computed(() => {
      const tipoInicial = TIPOS_INCIDENCIAS_INICIALES.find(t => t.tipo === props.incidencia.tipo)
      return {
        ...props.incidencia,
        icono: props.incidencia.icono || tipoInicial?.icono || 'mdi-circle'
      }
    })

    const textoBotonResolver = computed(() => 
      runtimeConfig.TEXTO_BOTON_RESOLVER
    )

    const textoEstadoSolucionado = computed(() => 
      runtimeConfig.TEXTO_ESTADO_SOLUCIONADO
    )

    return {
      dialog,
      cerrar,
      cerrarParaNavegacion,
      abrirImagenCompleta,
      formatDate,
      abrirConfirmacionSolucion,
      confirmarSolucion,
      cancelarConfirmacion,
      reportando,
      mostrarDialogoConfirmacion,
      mostrarDialogoAdvertencia,
      dialogImagen,
      truncateText,
      captchaContainer,
      compartir,
      mostrarDialogoWhatsApp,
      whatsAppShare,
      mostrarDialogoError,
      mensajeError,
      mostrarDialogoReporteInadecuado,
      reportarContenidoInadecuado,
      captchaContainerInadecuado,
      captchaEnabled,
      friendlyCaptchaSiteKey,
      geoLink,
      mostrarDialogoExito,
      notificationStatus,
      puedeConfirmarAvisoMunicipal,
      avisoMunicipalConfirmado,
      confirmandoAvisoMunicipal,
      confirmarAvisoMunicipal,
      mostrarConsentimientoAdicional,
      consentimientoAdicionalEnCurso,
      consentimientoAdicionalSolicitado,
      puedeConsentirAdicional,
      recordatorioAdicionalDias,
      consentirAdicional,
      cerrarDialogoExito,
      clickGeoLink,
      imagenSeleccionadaIndex,
      isFavorite,
      toggleFavorite,
      snackbar,
      snackbarText,
      añadirAFavoritas,
      enviarWhatsAppYFavoritos,
      nombreUsuario,
      appName,
      showWhatsAppButton,
      incidenciaConIcono,
      textoBotonResolver,
      textoEstadoSolucionado,
      canEditIncidents,
    };
  }
};
</script>

<style scoped>
.whatsapp-dialog-title { overflow-wrap: anywhere; }
.whatsapp-dialog-actions { gap: 4px; }
.whatsapp-dialog-actions :deep(.v-btn) { min-width: 0; max-width: 100%; height: auto; min-height: var(--v-btn-height, 36px); padding-block: 8px; margin: 0 !important; white-space: normal; }
.whatsapp-dialog-actions :deep(.v-btn__content) { min-width: 0; max-width: 100%; white-space: normal; overflow-wrap: anywhere; text-align: center; }

a {
  color: #000;
}

.detalle-incidencia {
  display: flex;
  flex-direction: column;
  height: 100%;
}

.imagen-container {
  position: relative;
}

.imagen-detalle {
  width: 100%;
  height: 300px;
  object-fit: cover;
  cursor: pointer;
}

.close-btn {
  position: absolute;
  top: 7px;
  left: 6px;
  background-color: hsla(0, 0%, 100%, 0.8) !important;
  z-index: 1;
  width: 44px !important;
  height: 44px !important;
}

.admin-edit-header-btn {
  position: absolute;
  top: 7px;
  left: 58px;
  z-index: 1;
  width: 44px !important;
  height: 44px !important;
  color: hsl(0, 0%, 22%) !important;
  background-color: hsla(0, 0%, 100%, 0.88) !important;
  box-shadow: 0 1px 3px hsla(0, 0%, 0%, 0.18);
}

.pastillas-container {
  position: absolute;
  top: 10px;
  right: 10px;
  display: flex;
  gap: 5px;
  align-items: center;
  z-index: 1;
}

.popup-chip, .estado-pastilla {
  background-color: rgba(255, 255, 255, 0.8);
  color: #333;
  padding: 4px 8px;
  border-radius: 16px;
  font-size: 12px;
  display: flex;
  align-items: center;
}

.estado-pastilla {
  padding: 4px 8px;
  border-radius: 16px;
  font-size: 12px;
  color: white;
}

.mapa-detalle {
  height: 300px;
  width: 100%;
  margin-top: 20px;
}

/* Estilos para el marcador personalizado */
.custom-div-icon {
  background: none;
  border: none;
}

.marker-pin {
  width: 30px;
  height: 30px;
  border-radius: 50% 50% 50% 0;
  background: #c30b82;
  position: absolute;
  transform: rotate(-45deg);
  left: 50%;
  top: 50%;
  margin: -15px 0 0 -15px;
}

.marker-pin::after {
  content: '';
  width: 24px;
  height: 24px;
  margin: 3px 0 0 3px;
  background: #fff;
  position: absolute;
  border-radius: 50%;
}

.v-card__text {
  flex-grow: 1;
  overflow-y: auto;
}

.v-card__actions {
  padding: 16px;
}

.w-100 {
  width: 100%;
}

.whatsapp-report-button :deep(.v-btn__content) {
  display: flex;
  align-items: center;
  min-height: 20px;
  line-height: 20px;
}

.whatsapp-action-icon {
  flex: 0 0 20px;
  margin-right: 4px;
  line-height: 20px;
}

.whatsapp-report-count {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-left: 10px;
  padding-left: 10px;
  border-left: 1px solid rgba(255, 255, 255, 0.38);
  font-size: 0.875em;
  font-variant-numeric: tabular-nums;
  line-height: 20px;
  opacity: 0.84;
}

.whatsapp-report-count :deep(.v-icon) {
  flex: 0 0 20px;
  line-height: 20px;
}

.mapa-container {
  position: relative;
  height: 40vh;
}

.frc-captcha {
  margin: 0.5em auto;
}

.spam-placeholder {
  display: flex;
  justify-content: center;
  align-items: center;
  background-color: #f0f0f0;
  height: 270px;
}

.subtitle-text {
  color: grey;
  font-size: smaller;
}

#botones-detalle {
  gap: 0px !important;
}

.report-spam-btn span{
  text-decoration: underline;
  color: grey;
}

.imagen-container {
  position: relative;
}

.popup-chip {
  background-color: rgba(255, 255, 255, 0.8);
  color: #333;
  padding: 4px 8px;
  border-radius: 16px;
  font-size: 12px;
  max-width: 300px;
}

.estado-pastilla {
  padding: 4px 8px;
  border-radius: 16px;
  font-size: 12px;
  color: white;
}

.close-fullscreen-btn {
  position: absolute;
  top: 20px;
  right: 20px;
  z-index: 1000;
  background-color: rgba(0, 0, 0, 0.5) !important;
}

.favorite-btn {
  width: 24px !important;
  height: 24px !important;
  background-color: rgba(0, 0, 0, 0.5) !important;
}

.favorite-btn .v-icon {
  font-size: 16px;
}

.text-caption {
  color: hsl(0, 0%, 30%);
}

/** Estilos botones carrusel **/

.custom-carousel :deep(.v-carousel__controls) {
  opacity: 0.8; /* Ajusta este valor según la opacidad deseada */
}

.custom-carousel :deep(.v-btn--icon) {
  opacity: 0.8 !important; /* Ajusta este valor según la opacidad deseada */
  background-color: hsla(0, 0%, 0%, 0.5); /* Fondo semi-transparente para los botones */
}

.custom-carousel :deep(.v-btn--icon:hover) {
  opacity: 0.8 !important; /* Aumenta la opacidad al pasar el mouse */
}

.custom-carousel :deep(.v-btn__content) {
  color: white; /* Color del icono de la flecha */
}

@media (min-width: 960px) {
  .v-dialog.v-dialog--fullscreen {
    max-width: 800px !important;
    margin: 24px auto !important;
    height: calc(100vh - 48px) !important;
    border-radius: 8px !important;
  }
}
</style>
