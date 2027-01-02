# Novedades de VideoCAT

Lo nuevo de cada versión del servidor y la web (el stack de Docker), la app para Android y el Companion de Windows, de la más reciente a la más antigua. Es la misma lista que muestra la web en **Novedades**. Cómo actualizar, las migraciones y los ajustes nuevos están en [OPERATIONS.md](OPERATIONS.md). English: [CHANGELOG.md](CHANGELOG.md).

## Companion de Windows 0.2.32-beta.1 (versión de prueba) · 2027-01-02

- **Motor de escaneo** nuevo, a prueba: en **Configuración → Avanzado** eliges qué discos lo usan. De fábrica, todos siguen con el actual.
- Puedes volver al motor actual cuando quieras, sin que los videos se lean de nuevo.
- Si el motor nuevo falla, el actual sigue con ese mismo escaneo y **Actividad** lo explica.

## Companion de Windows 0.2.31 · 2027-01-01

- **Configuración** es una ventana nueva: cuatro pestañas, sin botón Guardar. Cada cambio se guarda solo, casi todos se aplican sin reiniciar y cada uno se puede deshacer o volver a su valor de fábrica.
- **Actividad** también es nueva: una línea por cada cosa que pasó, con filtros por tema, avisos y búsqueda. Las revisiones sin novedades quedan en **Detalle**, y **Copiar** se lleva las líneas que ves.
- **Iniciar con Windows**, si lo activas en General: queda listo junto al reloj, sin abrir ventanas.
- Puedes poner un disco en pausa mientras se escanea, y el escaneo se detiene enseguida.
- Un video con un tramo dañado en el medio ya no se marca como «cortado»: se sacan también las capturas de la parte sana, y se lee una sola vez hasta que el archivo cambie.
- Copiar y verificar archivos en traslados y descargas es más rápido, y los videos recién copiados a un disco se catalogan sin una pausa por cada uno.
- Los avisos ya no aparecen como errores, y si Windows tiene reservado el puerto del Companion, se usa otro y se explica en una línea.

## Servidor y web 0.2.76 · 2026-12-27

- Los videos dañados con pocas capturas ya no se vuelven a leer en cada revisión del disco, solo cuando el archivo cambia.
- Los videos que un Companion anterior marcó como cortados se leen una vez más con la 0.2.31-beta.2 o posterior, que distingue un corte de un tramo dañado en el medio.
- Si se pierden las capturas de un video dañado o cambias su tamaño, se vuelven a hacer las que se pueden.

## Companion de Windows 0.2.31-beta.2 (versión de prueba) · 2026-12-27

- Un video con un tramo dañado en el medio ya no se marca como «cortado»: se sacan también las capturas de la parte sana que sigue.
- Si una captura cae en un tramo dañado, se usa la primera imagen sana que sigue, con su minuto real.
- Un video dañado se lee una sola vez y no se repite en cada revisión, hasta que el archivo cambie.
- **Actividad** lo dice con palabras («1 de 15 capturas no salió: ese tramo del video está dañado») y como aviso, no como error.

## Companion de Windows 0.2.31-beta.1 (versión de prueba) · 2026-12-27

- Los traslados y las descargas copian los archivos en bloques más grandes, así que verificar cada copia tarda menos.
- Los videos que acabas de copiar a un disco se catalogan sin una pausa por cada archivo.
- **Actividad** dice cuánto tardó cada parte de un escaneo o un traslado, y **Copiar tiempos** copia los últimos, sin nombres ni rutas.
- Si el Companion se detiene, **Actividad** lo avisa, muestra las últimas líneas y vuelve sola cuando responde.
- Por dentro, las ventanas las sirve el propio Companion y ya no dependen de Electron: es un paso más hacia una versión más liviana.

## Servidor y web 0.2.75 · 2026-12-27

- Mucho más rápido con catálogos grandes: con 50 000 videos, los contadores y Duplicados responden en unas décimas de segundo en vez de 4 o 5 s, buscar un nombre es casi inmediato y Carpetas y Uso por carpeta descargan una décima parte.
- La búsqueda de duplicados ya no detiene lo demás mientras trabaja, y los filtros y los discos recomendados ya no fallan con más de 32 000 videos.
- Cambiar el PIN de las carpetas privadas o quitar un patrón protegido pide el PIN actual, con un máximo de 6 intentos cada 15 minutos. Agregar patrones no pide nada.
- Sin el PIN, los nombres de las carpetas privadas y de sus videos ya no aparecen en Actividad, Auditoría, Traslados, favoritas ni Administración. Un video que todavía no está en el catálogo se ve como «Nombre oculto» mientras se escanea.
- El servidor resiste direcciones malformadas y limita las conexiones que no se identifican.

## Servidor y web 0.2.74 · 2026-12-19

- Las carpetas con estrella pueden agrupar solas: con «Agrupar automáticamente», los videos que llevan su nombre o sus palabras clave como palabras completas se suman a un traslado, los que ya están en tus discos y los que vayan llegando.
- Antes de activarlo ves cuántos videos se suman y cuáles no se mueven solos: favoritas, los que están en otra carpeta con estrella, los que ignoraste y los que coinciden con dos carpetas automáticas.
- Unas ayudas explican qué hace cada cosa y en qué se diferencian las carpetas favoritas de las carpetas con estrella; Uso por carpeta muestra cuántas favoritas tienes y cuáles son.

## Servidor y web 0.2.73 · 2026-12-19

- Al cambiar el PIN de las carpetas privadas, se cierran en todos los navegadores y teléfonos que las tenían abiertas, no solo en el que lo cambiaste.
- Los intentos fallidos de otra persona de conectarse como Companion ya no dejan a tu Companion sin poder reconectarse por unos minutos.

## Servidor y web 0.2.72 · 2026-12-13

- Un video que abrís desde el catálogo sigue con lo que estás viendo: en una carpeta, o con una búsqueda o un filtro, el siguiente (en orden o aleatorio) sale de ahí, entre los discos conectados.
- En orden, al terminar un video sigue el próximo de la vista, aunque esté en otra página, y se detiene al llegar al final.
- En tablet, la hoja de «Modo visualización» ya se muestra por encima de las miniaturas.

## Servidor y web 0.2.71 · 2026-12-12

- Versión de seguridad: corrige dos fallos publicados el 9 de diciembre en la librería del canal remoto (ws) con los que alguien podía agotar la memoria del servidor o hacerlo caer.

## Companion de Windows 0.2.30 · 2026-12-12

- Versión de seguridad: el Companion corre sobre Node.js 24.24.0, con los arreglos de diciembre en las conexiones cifradas, y la bandeja sobre Electron 43.9.2.
- FFmpeg 8.1.4: lee con más cuidado archivos FLAC, JPEG 2000, NSV, Bink y DASH dañados o raros.

## Servidor y web 0.2.70 · 2026-12-12

- Versión de seguridad: Node.js 24.24.0 en el servidor, con los arreglos de noviembre y diciembre (entre ellos, las conexiones cifradas a buckets S3), más las actualizaciones del sistema de las imágenes y de Fastify.

## Servidor y web 0.2.69 · 2026-12-06

- **Administración › Discos** marca cada disco con un chip: «Al día» en verde si se conectó o escaneó hace poco, y «Reconectar» en rojo cuando lleva demasiado sin conectarse. Los días de cada uno se eligen ahí mismo (30 y 60 por defecto).
- Cuando un video no se puede reproducir, el aviso dice por qué: ningún Companion tiene el disco conectado, su canal remoto no está abierto o no ofrece reproducción remota.

## Companion de Windows 0.2.29 · 2026-12-06

- El canal remoto se abre apenas arranca el Companion: la reproducción remota ya no espera a que termine la primera revisión de los discos conectados, que con muchas capturas por rehacer podía durar horas.
- Los borrados, descargas y traslados pendientes tampoco esperan a esa primera revisión.
- Un clip corto ya no se avisa como «video cortado»: solo cuando faltan al menos 10 segundos de imagen.

## Companion de Windows 0.2.28 · 2026-12-06

- Trae su propio FFmpeg: ya no hace falta instalarlo aparte para leer los videos y hacer las capturas.
- Mientras copias archivos a un disco, los que todavía se están copiando esperan a la próxima revisión, y las capturas se dejan para cuando el disco deje de recibir datos.
- Si una captura no se puede leer, busca la imagen un poco más adelante (2, 10 y 30 s) y después un poco antes, sin repetir la captura anterior.
- Un video que se corta antes de lo que dice su cabecera se avisa como tal («no tiene imagen después de 1:25»), con las capturas que sí tiene.
- Si falta FFmpeg, un solo aviso y los videos quedan para la próxima revisión, en vez de un error por video.

## Servidor y web 0.2.68 · 2026-12-06

- Al abrir VideoCAT, el gato del logo cierra los ojos despacio mientras se comprueba la sesión; en la app de Android es el mismo de la pantalla de inicio, sin saltos.
- Lo que todavía está cargando se ve como formas grises con la forma de lo que viene (tarjetas, grupos de Duplicados, filas, el mapa de carpetas), también en el navegador, en vez de «Cargando…».
- **Disco en riesgo** pasa a ser un escudo discreto junto al lápiz de renombrar, en Administración; al pasar el cursor explica qué hace.
- Un video cortado (más corto de lo que dice su cabecera) queda marcado como incompleto y ya no se reintentan sus capturas en cada revisión, hasta que el archivo cambie.

## Companion de Windows 0.2.28-beta.1 (versión de prueba) · 2026-12-06

- Trae su propio FFmpeg: ya no hace falta instalarlo aparte para leer los videos y hacer las capturas.
- Mientras copias archivos a un disco, los que todavía se están copiando esperan a la próxima revisión, y las capturas se dejan para cuando el disco deje de recibir datos.
- Si falta FFmpeg, un solo aviso y los videos quedan para la próxima revisión, en vez de un error por video.

## Servidor y web 0.2.67 · 2026-12-06

- **Duplicados** muestra el nombre y la carpeta completos de cada copia, y marca la parte que cambia entre dos nombres parecidos («(copia)», la extensión, una fecha).
- **Disco en riesgo** (Administración): sus copias se proponen para borrar y se conserva la de cualquier otro disco, también en el modo asistido y en «Conecta primero».

## Servidor y web 0.2.66 · 2026-12-05

- Los controles del reproductor de la web aparecen con solo pasar el mouse por encima, y se esconden (con el puntero) cuando se queda quieto o sale del video.

## Servidor y web 0.2.65 · 2026-12-05

- **El reproductor de la web se ve como el de la app**: título y aleatorio arriba; abajo la barra de tiempo con silenciar, anterior, reproducir, siguiente, ajuste (ajustar, llenar o estirar), imagen en imagen y pantalla completa.
- Al darle play el video ya no cambia de tamaño: ocupa el lugar de la miniatura, que queda de fondo con un círculo de carga hasta que arranca. **Anterior** vuelve al inicio, o en los primeros 3 segundos al video que viste antes.

## App para Android 1.3.0 · 2026-12-05

- **Reproductor nuevo**: arriba el título con pista de audio, subtítulos y aleatorio; abajo la barra de tiempo con candado, anterior, reproducir, siguiente, ajuste (ajustar, llenar o estirar) e imagen en imagen.
- **Gestos en toda la pantalla**: de lado adelanta o atrasa; arriba o abajo en la mitad derecha cambia el volumen, y en la izquierda el brillo (vuelve al cerrar el reproductor). Los bordes de arriba y abajo quedan para el sistema.
- **Anterior** vuelve al inicio del video, o en sus primeros 3 segundos al video que viste antes (con el servidor 0.2.64).

## Servidor y web 0.2.64 · 2026-12-05

- **Capturas** dice cuándo se rehacen las de cada disco (al conectarlo, al reiniciar el Companion o cada 15 minutos; un bucket, en su próximo escaneo) y el avance se actualiza solo.
- En la app de Android 1.3.0, **Anterior** vuelve al video que viste antes.

## Companion de Windows 0.2.27 · 2026-12-05

- Hace las capturas al tamaño que pide el servidor (Administración → Capturas) y rehace las de otro tamaño al conectar el disco.
- Solo se abren, borran o descargan archivos de video, nunca un programa que haya en el disco.
- El registro de actividad sigue el idioma del Companion.

## Servidor y web 0.2.63 · 2026-12-05

- **Tamaño de las capturas** (Administración → Capturas): 480, 640 (el de siempre), 960, 1280 (720p), 1920 (1080p) o 3840 px (2160p · 4K), en general o por disco. Antes de guardar dice cuánto ocuparían frente al espacio libre del servidor y avisa si no alcanza.
- Las capturas se rehacen al conectar cada disco (un bucket, en su siguiente escaneo); las de antes quedan hasta tener su reemplazo, y un video más angosto nunca se agranda. Hace falta el Companion 0.2.27.

## Companion de Windows 0.2.27-beta.1 (versión de prueba) · 2026-12-05

- Hace las capturas al tamaño que pide el servidor y rehace las de otro tamaño al conectar el disco.

## Servidor y web 0.2.62 · 2026-12-05

- **Zoom en el visor de capturas** (detalle y Review): la rueda acerca y aleja donde está el puntero, con zoom se arrastra la imagen, el doble clic alterna 2,5×, y las teclas `+`, `-` y `0` también sirven. En el teléfono, pellizcar con dos dedos.

## Servidor y web 0.2.61 · 2026-11-30

- Al pasar de página con **Anterior** o **Siguiente**, la lista sube sola hasta el primer video de la página nueva.

## Servidor y web 0.2.60 · 2026-11-29

- **Videos privados** en el menú «Más»: todas las carpetas protegidas en un solo lugar, con búsqueda. Se abre con la huella en la app de Android 1.2.0, o con el PIN.
- **Reproducción aleatoria** en el menú «Más»: arma una lista al azar con los videos de los discos disponibles, sin repetir, que empieza con 10 y crece hasta 500 mientras ves el primero.
- Dentro de la app de Android 1.2.0, una carpeta protegida pide la huella antes que el PIN. La primera vez en cada teléfono hace falta el PIN una vez.

## App para Android 1.2.0 · 2026-11-29

- Las carpetas protegidas se abren con la huella: el PIN solo aparece si la huella no puede, y la primera vez en el teléfono. Necesita el servidor 0.2.60.

## App para Android 1.1.1 · 2026-11-29

- Mientras un video carga, en el reproductor solo se ve el círculo de carga: los botones del centro aparecen cuando el video arranca.

## Servidor y web 0.2.59 · 2026-11-29

- **Novedades**: lo nuevo de cada versión del servidor, la app de Android y el Companion, en el menú y en GitHub. Después de cada actualización aparece un aviso para verlo.

## Servidor y web 0.2.58 · 2026-11-29

- **Entrar con la huella, sin contraseña**, desde la app de Android 1.1.0: durante 60 días, y con las carpetas protegidas después de escribir su PIN una vez en ese teléfono. **Perfil › Acceso con huella** muestra esos teléfonos y cierra el acceso de cualquiera.
- Vista **Carpetas** en el catálogo, junto a cuadrícula y lista: todas las carpetas por nombre, con búsqueda instantánea, cuántos videos tiene cada una y en qué discos está. Al abrir una, cada video muestra su disco.
- **Modo visualización** en el menú «Más» de la app de Android 1.1.0: la pantalla con el brillo que elijas mientras VideoCAT está abierta.

## App para Android 1.1.0 · 2026-11-29

- Con el bloqueo con huella activado, la huella también reemplaza a la contraseña de VideoCAT durante 60 días, y abre las carpetas protegidas después de escribir su PIN una vez en el teléfono. Un solo aviso desbloquea la app e inicia la sesión. Necesita el servidor 0.2.58.
- **Modo visualización**: fija el brillo de la pantalla mientras usas VideoCAT, por ejemplo alto para ver videos, y lo recuerda. Al salir de la app, el teléfono vuelve a su brillo.

## Servidor y web 0.2.57 · 2026-11-28

- Los números del catálogo y de Review se ven completos en el teléfono, en dos filas de dos, sin deslizar de lado.

## App para Android 1.0.0 · 2026-11-28

- Primera versión estable para todos, como APK en GitHub Releases. Es la 0.5.0 sin la marca de prueba.

## Servidor y web 0.2.56 · 2026-11-28

- En el teléfono, los discos son una sola línea: cuántos hay elegidos, sus iniciales y sus nombres. **Elegir** abre la lista completa desde abajo, sin deslizar de lado.
- Dentro de la app de Android, mientras cargan los datos se ven formas grises en su lugar, en vez de «Cargando...» y ceros.

## App para Android 0.5.0 (versión de prueba) · 2026-11-28

- **Se actualiza desde GitHub**: avisa cuando sale una versión nueva y la instala al confirmar, sin obligar. Cada descarga se comprueba antes de abrir el instalador.
- Al deslizar para avanzar, una barra fina abajo en lugar del recuadro en el centro del video.

## Servidor y web 0.2.55 · 2026-11-28

- Los botones crecen con su texto cuando el teléfono usa letra grande.
- **Ajustes de la app** también en el menú «Más» y en la barra lateral de la app de Android.

## App para Android 0.4.0 (versión de prueba) · 2026-11-28

- La huella funciona como la contraseña de la app: la vuelve a pedir al cerrarla, al bloquear el teléfono y después de 0, 1, 5 o 15 minutos fuera. Los ajustes se abren desde la propia app.
- **Deslizar para avanzar** en el reproductor, como en MX Player, y un gato que cierra los ojos mientras carga.

## App para Android 0.3.0 (versión de prueba) · 2026-11-27

- **Bloqueo con huella** (o rostro, o el PIN del teléfono) para abrir VideoCAT.
- Audio AC3, E-AC3, DTS y TrueHD en el reproductor, aunque el teléfono no lo traiga.

## Servidor y web 0.2.54 · 2026-11-27

- Dentro de la app de Android, **Reproducir remotamente** usa el reproductor del teléfono: MKV y HEVC, con la pantalla apagada e imagen en imagen.
- El botón atrás de Android cierra el detalle, un diálogo o un menú antes de salir de la sección.

## App para Android 0.2.0 (versión de prueba) · 2026-11-27

- **Reproductor nativo**: MKV, MP4, WebM y más, siguiente y aleatorio, imagen en imagen y reproducción con la pantalla apagada.

## Servidor y web 0.2.53 · 2026-11-27

- VideoCAT funciona completo por `http://` con una dirección de la red de casa: los cambios y **Copiar** ya no fallan en silencio.
- Lista para la app de Android.

## App para Android 0.1.0 (versión de prueba) · 2026-11-27

- Primera versión: abre tu propio servidor de VideoCAT en una app, con atrás, descargas y el color del tema en las barras del sistema.

## Servidor y web 0.2.52 · 2026-11-27

- Versión de seguridad tras una revisión completa. Hay que volver a iniciar sesión: las sesiones quedan atadas a la contraseña de administrador.
- **Salir** cierra la sesión del todo, no solo en ese navegador, y los límites de intentos de inicio de sesión y de PIN ya no se pueden burlar.

## Companion de Windows 0.2.26-beta.1 (versión de prueba) · 2026-11-27

- Solo se abren, borran o descargan archivos de video, nunca un programa que haya en el disco.

## Servidor y web 0.2.51 · 2026-11-22

- Los videos se pueden abrir **a pantalla completa**, con sus capturas grandes y todos los datos a la vez (**Abrir en**, o `F`). Cada navegador recuerda su elección.

## Companion de Windows 0.2.25-beta.1 (versión de prueba) · 2026-10-29

- El registro de actividad del Companion también sigue su idioma.

## Companion de Windows 0.2.24 · 2026-10-28

- La bandeja y sus ventanas también llevan las correcciones de seguridad de Node.js de octubre de 2026.

## Companion de Windows 0.2.23 · 2026-10-24

- **Salud de los discos (SMART)** y el Companion en inglés, según el idioma de Windows o el que elijas.

## Servidor y web 0.2.50 · 2026-10-23

- Corrección de seguridad en el servidor (zod 4.6.7).

## Servidor y web 0.2.49 · 2026-10-23

- **Salud de los discos**: Administración muestra el estado SMART de cada disco y avisa en todas las secciones cuando uno puede fallar (Companion 0.2.23).

## Servidor y web 0.2.48 · 2026-10-23

- **Archivos con problema de lectura** (sectores dañados): filtro en el catálogo, aviso por disco y **Volver a leerlos** (Companion 0.2.22).

## Companion de Windows 0.2.22 · 2026-10-23

- Lecturas con tiempo límite: un disco que deja de responder ya no traba escaneos, traslados ni borrados.

## Servidor y web 0.2.47 · 2026-10-22

- **Buckets S3** como si fueran discos: se catalogan, se reproducen y se descargan (Administración › Almacenamiento S3).

## Servidor y web 0.2.46 · 2026-10-22

- Duplicados avisa cuando la selección de discos oculta grupos, con **Ver todos**.

## Servidor y web 0.2.45 · 2026-10-22

- Las carpetas renombradas no se vuelven a escanear, y una copia en el mismo disco ya no le quita la ficha al original (Companion 0.2.21).
- Los discos se reconocen por su marcador, nunca por la letra, y el nombre que eliges en la web llega al disco.

## Companion de Windows 0.2.21 · 2026-10-22

- El agente corre con su propio Node.js con las correcciones de seguridad, y descarga videos de buckets S3.

## Servidor y web 0.2.44 · 2026-10-21

- Versión de seguridad: Node.js 24.22.1 en el servidor y el Companion.

## Servidor y web 0.2.43 · 2026-10-20

- Junto al número de videos, el tamaño total de todas las coincidencias de la búsqueda y los filtros.

## Servidor y web 0.2.42 · 2026-10-18

- Un archivo que deja de responder ya no traba el escaneo: queda **En riesgo** y se sigue con el resto (Companion 0.2.16). El ícono de la bandeja dice qué está haciendo.

## Servidor y web 0.2.41 · 2026-10-18

- El ícono del Companion se anima con el color de acento mientras trabaja (Companion 0.2.15).

## Servidor y web 0.2.40 · 2026-10-17

- El control de traslados del encabezado pasa a ser un ícono.

Las versiones anteriores a la 0.2.40 del stack están descritas en [OPERATIONS.md](OPERATIONS.md).
