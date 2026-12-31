<template>
  <v-app>
    <v-main class="d-flex align-center justify-center bg-grey-lighten-4">
      <v-card max-width="440" width="100%" class="ma-4 pa-4" elevation="2">
        <p class="text-overline text-primary px-4">{{ appName }}</p>
        <v-card-title class="text-wrap" tag="h1">{{ titulo }}</v-card-title>
        <v-card-text>
          <p v-if="resultado" ref="resultadoTexto" tabindex="-1" role="status" class="resultado-texto">{{ resultado }}</p>
          <template v-else>
            <p>Confirma solo si lo has comprobado presencialmente.</p>
            <p class="mt-2">{{ choice === 'si' ? 'El aviso quedará resuelto.' : 'Guardaremos tu comprobación.' }}</p>
            <p v-if="errorTemporal" role="alert" class="mt-4 text-error">{{ errorTemporal }}</p>
          </template>
        </v-card-text>
        <v-card-actions class="px-4 pb-4">
          <v-btn v-if="!resultado" block size="large" variant="flat" color="primary" :loading="enviando" :disabled="enviando" @click="enviar">
            {{ choice === 'si' ? 'Sí, ya se solucionó' : 'No, sigue ahí' }}
          </v-btn>
          <v-btn v-else-if="incidenciaId" block size="large" variant="flat" :href="'/i/' + incidenciaId" color="primary">Ver aviso</v-btn>
          <v-btn v-else block size="large" variant="flat" href="/" color="primary">Volver a {{ appName }}</v-btn>
        </v-card-actions>
      </v-card>
    </v-main>
  </v-app>
</template>

<script setup>
import { computed, nextTick, ref } from 'vue'
import { getRuntimeConfig } from '../utils/runtimeConfig'

const props = defineProps({ choice: String, token: String })
const appName = getRuntimeConfig().APP_NAME
const enviando = ref(false)
const valido = ['si', 'no'].includes(props.choice) && Boolean(props.token)
const resultado = ref(valido ? '' : 'Este enlace no es válido. Abre de nuevo el enlace del correo.')
const errorTemporal = ref('')
const incidenciaId = ref(null)
const resultadoTexto = ref(null)
const titulo = computed(() => resultado.value
  ? (incidenciaId.value ? 'Comprobación registrada' : 'Enlace no disponible')
  : (props.choice === 'si' ? '¿Ya se ha solucionado?' : '¿Sigue pendiente?'))

async function mostrarResultado(texto, id = null) {
  incidenciaId.value = id
  resultado.value = texto
  await nextTick()
  resultadoTexto.value?.focus()
}

async function enviar() {
  if (!valido || enviando.value || resultado.value) return
  enviando.value = true
  errorTemporal.value = ''
  try {
    const response = await fetch('/api/notificaciones/comprobar', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      referrerPolicy: 'no-referrer',
      body: JSON.stringify({ token: props.token, choice: props.choice }),
    })
    if (!response.ok) {
      if (response.status === 410 || response.status === 400) {
        await mostrarResultado('Este enlace no es válido, ha caducado o ya se ha respondido.')
      } else {
        errorTemporal.value = response.status === 429
          ? 'Demasiados intentos. Espera un momento y vuelve a intentarlo.'
          : 'No se ha podido confirmar ahora. Vuelve a intentarlo.'
      }
      return
    }
    const data = await response.json()
    const id = data?.incidenciaId
    if (data?.ok !== true || !Number.isSafeInteger(id) || id < 1 ||
        data.choice !== props.choice || !['activa', 'solucionada'].includes(data.state) ||
        typeof data.closedByEmail !== 'boolean' || typeof data.replayed !== 'boolean' ||
        (props.choice === 'si' && data.state !== 'solucionada')) {
      errorTemporal.value = 'No se ha podido confirmar ahora. Vuelve a intentarlo.'
      return
    }
    if (props.choice === 'no') {
      await mostrarResultado(data.state === 'solucionada'
        ? 'Gracias. Hemos registrado que sigue pendiente. El aviso no se ha reabierto automáticamente.'
        : 'Gracias. Hemos registrado que sigue pendiente.', id)
    } else {
      await mostrarResultado(data.closedByEmail
        ? 'Incidencia marcada como solucionada.'
        : 'El aviso ya estaba solucionado. Gracias por comprobarlo.', id)
    }
  } catch {
    errorTemporal.value = 'No se ha podido confirmar ahora. Vuelve a intentarlo.'
  } finally {
    enviando.value = false
  }
}
</script>

<style scoped>
/* Solo recibe foco programático para anunciar el resultado; no es un control. */
.resultado-texto:focus {
  outline: none;
}
</style>
