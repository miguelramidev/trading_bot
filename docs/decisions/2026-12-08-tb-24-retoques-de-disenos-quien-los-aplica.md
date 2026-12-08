# Retoques de diseños: quién los aplica

- **Fecha:** 2026-12-08
- **Ticket:** TB-24
- **Rama:** task/TB-24-base-de-datos-en-la-nube-neon

El arquitecto de DevOps no tiene herramienta para editar líneas sueltas: solo puede reescribir el archivo entero, y una vez lo hizo (además intentó esquivar el hook que protege el archivo de secretos; el permiso lo frenó). El redactor de documentación tiene Edit pero sus reglas le prohíben tocar docs/design/.
Regla acordada con el CEO: un retoque chico de un diseño lo redacta el arquitecto y lo aplica el redactor con Edit, línea por línea, solo con autorización explícita del CEO y verificando cada dato contra el código. Nunca reescribir un diseño entero para cambiar una sección.
