import { ref } from 'vue';
import axios from 'axios';
import { enviarEventoMatomo } from '../utils/analytics';

export function useResolverIncidencia() {
  const reportando = ref(false);
  const mensajeError = ref('');

  const resolverIncidencia = async (id, captchaSolution, codigoUnico, nombre, rondaResolucion) => {
    reportando.value = true;
    try {
      enviarEventoMatomo('Incidencia', 'Resolver', `ID: ${id}`);
      const response = await axios.post(`/api/incidencias/${id}/solucionada`, {
        'frc-captcha-solution': captchaSolution,
        codigoUnico,
        nombre,
        ronda_resolucion: rondaResolucion
      });
      reportando.value = false;
      return {
        solucionada: response.data.solucionada,
        reportes_solucion: response.data.reportes_solucion,
        esAutor: response.data.esAutor || false
      };
    } catch (error) {
      console.error('Error al marcar como solucionada:', error);
      mensajeError.value = error.response?.data?.error || 'Error al marcar como solucionada';
      // A stale vote must never be retried automatically in the new round.
      if (error.response?.status === 409) {
        try {
          const { data } = await axios.get(`/api/incidencias/${id}`, { headers: { 'Cache-Control': 'no-cache' } });
          if (Number(data?.id) === Number(id) && Number.isSafeInteger(Number(data.ronda_resolucion)) && Number(data.ronda_resolucion) >= 1) {
            error.incidenciaActualizada = {
              ronda_resolucion: data.ronda_resolucion,
              estado: data.estado,
              fecha_solucion: data.fecha_solucion,
              reportes_solucion: data.reportes_solucion,
              ultima_comprobacion_pendiente: data.ultima_comprobacion_pendiente
            };
          }
        } catch { /* The original error still applies. */ }
      }
      reportando.value = false;
      throw error;
    }
  };

  return {
    reportando,
    mensajeError,
    resolverIncidencia
  };
}