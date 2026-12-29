<template>
  <v-app>
    <v-main class="d-flex align-center justify-center bg-grey-lighten-4">
      <v-card max-width="440" width="100%" class="ma-4 pa-2" elevation="2">
        <v-card-title class="text-wrap">¿Lo has comprobado presencialmente?</v-card-title>
        <v-card-text aria-live="polite">
          <p v-if="resultado">{{ resultado }}</p>
          <p v-else>Indica cómo está la incidencia solo si la has visto personalmente.</p>
        </v-card-text>
        <v-card-actions>
          <v-btn v-if="!resultado" color="primary" :loading="enviando" :disabled="enviando" @click="enviar">
            {{ choice === 'si' ? 'Sí, ya se solucionó' : 'No, sigue ahí' }}
          </v-btn>
          <v-btn v-else-if="incidenciaId" :href="'/i/' + incidenciaId" color="primary">Ver aviso</v-btn>
          <v-btn v-else href="/" color="primary">Volver a Basura Cero</v-btn>
        </v-card-actions>
      </v-card>
    </v-main>
  </v-app>
</template>

<script setup>
import { ref } from 'vue'

const props = defineProps({ choice: String, token: String })
const enviando = ref(false)
const valido = ['si', 'no'].includes(props.choice) && Boolean(props.token)
const resultado = ref(valido ? '' : 'Este enlace no es válido. Abre de nuevo el enlace del correo.')
const incidenciaId = ref(null)

async function enviar() {
  if (!valido || enviando.value || resultado.value) return
  enviando.value = true
  try {
    const response = await fetch('/api/notificaciones/comprobar', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      referrerPolicy: 'no-referrer',
      body: JSON.stringify({ token: props.token, choice: props.choice }),
    })
    if (!response.ok) {
      resultado.value = 'Este enlace no es válido o ha caducado.'
      return
    }
    const data = await response.json()
    const id = Number(data.incidenciaId)
    if (!data.ok || !Number.isSafeInteger(id) || id < 1 ||
        data.choice !== props.choice || !['activa', 'solucionada'].includes(data.state)) {
      resultado.value = 'No se ha podido completar la comprobación.'
      return
    }
    incidenciaId.value = id
    if (props.choice === 'no') {
      resultado.value = data.state === 'solucionada'
        ? 'Gracias. Hemos registrado que sigue pendiente. El aviso no se ha reabierto automáticamente.'
        : 'Gracias. Hemos registrado que sigue pendiente.'
    } else if (data.state === 'solucionada') {
      resultado.value = 'El aviso ya está marcado como solucionado. Gracias por comprobarlo.'
    } else {
      // El sistema de votaciones existente conserva nombre, CAPTCHA y código de autor local.
      window.location.assign('/i/' + id + '?confirmarSolucion=true')
    }
  } catch {
    resultado.value = 'No se ha podido completar la solicitud. Abre de nuevo el enlace del correo.'
  } finally {
    enviando.value = false
  }
}
</script>
