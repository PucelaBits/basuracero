<template>
  <v-app>
    <v-main class="d-flex align-center justify-center bg-grey-lighten-4">
      <v-card max-width="440" width="100%" class="ma-4 pa-2" elevation="2">
        <v-card-title class="text-wrap">{{ titulo }}</v-card-title>
        <v-card-text aria-live="polite">
          <p v-if="resultado">{{ resultado }}</p>
          <template v-else><p>Puedes dejar de recibir avisos sin borrar tu correo, o eliminarlo de esta incidencia.</p><p class="mt-3">Si no has creado este aviso, elimina tu correo.</p></template>
        </v-card-text>
        <v-card-actions class="flex-column align-stretch ga-2">
          <v-btn v-if="!resultado" color="primary" :loading="enviando" :disabled="enviando" @click="enviar('stop')">
            Dejar de recibir avisos
          </v-btn>
          <v-btn v-if="!resultado" variant="outlined" color="primary" :disabled="enviando" @click="enviar('delete')">Eliminar mi correo</v-btn>
          <v-btn v-if="resultado" href="/" color="primary">Volver a Basura Cero</v-btn>
        </v-card-actions>
      </v-card>
    </v-main>
  </v-app>
</template>

<script setup>
import { ref } from 'vue'

const props = defineProps({ action: String, token: String })
const enviando = ref(false)
const valido = props.action === 'cancelar' && Boolean(props.token)
const resultado = ref(valido ? '' : 'Este enlace no es válido. Abre de nuevo el enlace del correo.')
const titulo = 'Cancelar avisos'

async function enviar(choice) {
  if (!valido || enviando.value || resultado.value) return
  enviando.value = true
  try {
    const response = await fetch('/api/notificaciones/cancelar', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      referrerPolicy: 'no-referrer',
      body: JSON.stringify({ token: props.token, choice }),
    })
    resultado.value = response.ok
      ? (choice === 'delete' ? 'Hemos eliminado tu correo de esta incidencia y no recibirás más avisos.' : 'Ya no recibirás avisos de esta incidencia.')
      : 'Este enlace no es válido o ha caducado.'
  } catch {
    resultado.value = 'No se ha podido completar la solicitud. Abre de nuevo el enlace del correo.'
  } finally {
    enviando.value = false
  }
}
</script>
