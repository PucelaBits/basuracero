<template>
  <v-app>
    <v-main class="d-flex align-center justify-center bg-grey-lighten-4">
      <v-card max-width="440" width="100%" class="ma-4 pa-3" elevation="2">
        <p class="text-overline text-primary px-4">{{ appName }}</p>
        <v-card-title class="text-wrap" tag="h1">{{ titulo }}</v-card-title>
        <v-card-text>
          <p v-if="resultado" ref="resultadoTexto" tabindex="-1" role="status" class="resultado-texto">{{ resultado }}</p>
          <p v-else-if="cargando" role="status">Cargando aviso…</p>
          <template v-else-if="preview || fallbackPreview">
            <NotificationIncidentPreview v-if="preview" :photo="preview.photo" :street="preview.street" :type="preview.type" />
            <p v-else class="mb-3 text-medium-emphasis">No se ha podido cargar la foto. Puedes confirmar si reconoces el aviso del correo.</p>
            <p>Confirma solo si lo has comprobado presencialmente.</p>
          </template>
          <p v-if="!resultado && errorTemporal" role="alert" class="mt-3 text-error">{{ errorTemporal }}</p>
        </v-card-text>
        <v-card-actions class="px-4 pb-3 flex-column align-stretch">
          <template v-if="!resultado && (preview || fallbackPreview)">
            <v-btn v-for="(choice, index) in choices" :key="choice" block size="large" :variant="index === 0 ? 'flat' : 'outlined'" color="primary"
              :class="index === 1 ? 'ma-0 mt-2' : ''" :loading="enviando && lockedChoice === choice" :disabled="enviando || Boolean(lockedChoice && lockedChoice !== choice)" @click="enviar(choice)">
              {{ choice === 'si' ? 'Sí, ya se solucionó' : 'No, sigue ahí' }}
            </v-btn>
          </template>
          <v-btn v-else-if="!resultado && !cargando" block size="large" variant="flat" color="primary" @click="cargarPreview">Reintentar</v-btn>
          <v-btn v-else-if="resultado && incidenciaId" block size="large" variant="flat" :href="'/i/' + incidenciaId" color="primary">Ver aviso</v-btn>
          <v-btn v-else-if="resultado" block size="large" variant="flat" href="/" color="primary">Volver a {{ appName }}</v-btn>
        </v-card-actions>
      </v-card>
    </v-main>
  </v-app>
</template>

<script setup>
import { computed, nextTick, onMounted, ref } from 'vue'
import { getRuntimeConfig } from '../utils/runtimeConfig'
import { notificationPost, safePreviewPhoto, validEmailActionToken, validIncidentId, validPreview } from '../utils/notificationPreview'
import NotificationIncidentPreview from './NotificationIncidentPreview.vue'

const props = defineProps({ choice: String, token: String })
const appName = getRuntimeConfig().APP_NAME
const valido = ['si', 'no'].includes(props.choice) && validEmailActionToken(props.token)
const choices = computed(() => props.choice === 'no' ? ['no', 'si'] : ['si', 'no'])
const enviando = ref(false)
const cargando = ref(false)
const lockedChoice = ref(null)
const preview = ref(null)
const fallbackPreview = ref(false)
const resultado = ref(valido ? '' : 'Este enlace no es válido. Abre de nuevo el enlace del correo.')
const errorTemporal = ref('')
const incidenciaId = ref(null)
const resultadoTexto = ref(null)
const titulo = computed(() => resultado.value
  ? (incidenciaId.value ? 'Comprobación registrada' : 'Enlace no disponible')
  : '¿Se ha solucionado?')

async function mostrarResultado(texto, id = null) {
  incidenciaId.value = id
  resultado.value = texto
  await nextTick()
  resultadoTexto.value?.focus()
}

function resultadoSegun(choice, state, closedByEmail) {
  if (choice === 'no') return state === 'solucionada'
    ? 'Gracias. Hemos registrado que sigue pendiente. El aviso no se ha reabierto automáticamente.'
    : 'Gracias. Hemos registrado que sigue pendiente.'
  if (state !== 'solucionada') return 'Ya indicaste que estaba solucionada. La incidencia vuelve a estar pendiente.'
  return closedByEmail ? 'Incidencia marcada como solucionada.' : 'El aviso ya estaba solucionado. Gracias por comprobarlo.'
}

async function cargarPreview() {
  if (!valido || cargando.value || resultado.value) return
  cargando.value = true
  errorTemporal.value = ''
  try {
    const { status, data } = await notificationPost('/api/notificaciones/comprobar/preview', { token: props.token })
    if ([400,410].includes(status)) return await mostrarResultado('Este enlace no es válido o ha caducado.')
    if (status >= 500) { fallbackPreview.value = true; return }
    if (status !== 200 || !validPreview(data) || !['activa','solucionada'].includes(data.state) ||
      ![null,'si','no'].includes(data.usedChoice) || typeof data.closedByEmail !== 'boolean') {
      errorTemporal.value = 'No se ha podido cargar el aviso. Vuelve a intentarlo.'
      return
    }
    if (data.usedChoice !== null) return await mostrarResultado(resultadoSegun(data.usedChoice,data.state,data.closedByEmail), data.incidenciaId)
    preview.value = { ...data, photo: safePreviewPhoto(data.photo) }
  } catch {
    // The preview is optional for already existing email links; a transient
    // failure may not block an explicit response to the original email.
    fallbackPreview.value = true
  } finally { cargando.value = false }
}

async function enviar(choice) {
  if (!valido || (!preview.value && !fallbackPreview.value) || enviando.value || resultado.value || !choices.value.includes(choice) || (lockedChoice.value && lockedChoice.value !== choice)) return
  lockedChoice.value = choice
  enviando.value = true
  errorTemporal.value = ''
  try {
    const { status, data } = await notificationPost('/api/notificaciones/comprobar', { token: props.token, choice })
    if ([400,410].includes(status)) return await mostrarResultado('Este enlace no es válido, ha caducado o ya se ha respondido.')
    if (status === 429) {
      errorTemporal.value = 'Demasiados intentos. Espera un momento y vuelve a intentar la misma opción.'
      return
    }
    if (status !== 200 || data?.ok !== true || !validIncidentId(data.incidenciaId) || (preview.value && data.incidenciaId !== preview.value.incidenciaId) ||
      data.choice !== choice || !['activa','solucionada'].includes(data.state) || typeof data.closedByEmail !== 'boolean' ||
      typeof data.replayed !== 'boolean' || (choice === 'si' && data.state !== 'solucionada' && !data.replayed)) throw Error('response')
    await mostrarResultado(resultadoSegun(choice,data.state,data.closedByEmail),data.incidenciaId)
  } catch {
    // The response may have been lost after the server committed. Only allow
    // repeating the same idempotent answer, never switching it in uncertainty.
    errorTemporal.value = 'No se ha podido confirmar ahora. Vuelve a intentar la misma opción.'
  } finally { enviando.value = false }
}
onMounted(cargarPreview)
</script>
<style scoped>
.resultado-texto:focus { outline: none; }
</style>
