CREATE TRIGGER IF NOT EXISTS notification_reopen_guard AFTER UPDATE OF estado ON incidencias
WHEN OLD.estado IS NOT NEW.estado AND ((OLD.estado!='activa' AND NEW.estado='activa') OR NEW.estado='spam')
BEGIN
  UPDATE incidencias SET cierre_canal=NULL WHERE id=NEW.id;
  DELETE FROM notification_actions WHERE incidencia_id=NEW.id;
END;
