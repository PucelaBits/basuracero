<template>
  <div class="mb-3">
    <p v-if="type" class="font-weight-medium">{{ type }}</p>
    <p v-if="street" class="text-medium-emphasis text-body-2">{{ street }}</p>
  </div>
  <figure v-if="photo && !photoError" class="original-photo mb-3">
    <img :src="photo" alt="Foto original de la incidencia" referrerpolicy="no-referrer" @error="photoError = true" />
    <figcaption class="text-caption text-medium-emphasis mt-1">Foto original del aviso</figcaption>
  </figure>
</template>

<script setup>
import { ref, watch } from 'vue'
const props = defineProps({ photo: String, street: String, type: String })
const photoError = ref(false)
watch(() => props.photo, () => { photoError.value = false })
</script>

<style scoped>
.original-photo { margin: 0; }
.original-photo img { width: 100%; aspect-ratio: 16 / 9; max-height: 180px; object-fit: contain; display: block; border-radius: 6px; background: #f2f2f2; }
</style>
