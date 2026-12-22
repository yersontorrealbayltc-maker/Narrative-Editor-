# Política de Seguridad y Privacidad — Narrative Editor

## Controles implementados
1. **Contención de rutas**: toda lectura/escritura en disco pasa por `resolveWithin` y `isValidProjectId`, bloqueando secuencias de escape (`..`, rutas absolutas externas y nombres malformados).
2. **Sin ejecución desde proyectos**: los archivos `.narrative` se parsean estrictamente como datos JSON validados por esquema (`validateNarrativeProject`). Nunca se evalúa código desde un proyecto.
3. **Ejecución segura de procesos**: `ffmpeg` y `ffprobe` se invocan mediante `execFile` / `spawn` con arreglos de argumentos explícitos (sin shell), eliminando inyección de comandos.
4. **Guardado atómico**: los cambios se escriben en archivos temporales con `fsync` antes de reemplazar `project.narrative`.
5. **Validación de archivos multimedia**: las subidas verifican extensión y cabecera de streams reales con `ffprobe`, eliminando de inmediato archivos corruptos o sin pistas válidas.
6. **Privacidad local**: el editor opera sin enviar videos, audios ni proyectos a servicios externos.
