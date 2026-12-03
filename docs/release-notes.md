# Vault {{version}}

## English

### What's new

Copying
- Pointing at a field shows Copy; a click on its row copies the value.
- Values cannot be selected, so a click always copies the whole value.
- Reveal and Hide no longer copy the password, and only one value is shown at a time.
- Copied values stay out of the Windows clipboard history and the cloud clipboard.

Window
- Vault opens at the size it had when it closed, maximised included.
- The window can be as small as 360 by 336.
- Under 560 px wide, Vault shows one column with a Back button. From 560 px, the list and the entry show side by side.
- The border of the list can be dragged. Vault keeps its width after a restart.

Favourites
- Favourites stay at the top of the list in every filter.

Requests
- When Vault is closed, a request from an agent opens a small window of its own.
- Reject and Approve side by side, with the time left at the top.
- A request to run commands shows the folder where they run.
- The window closes after the last answer.

API keys
- ONEM1ND can use an API key once it is allowed on the key, and asks once in Vault before its first read, as Lyra does.

Short values
- Saving a value under 8 characters asks first, because Vault cannot guarantee it is hidden in command output. The entry marks it.

Clearer screens
- Shorter option names and fewer lines of text.
- Even spacing on every screen.
- Every control shows when it is pressed.
- The keyboard focus stays in place when the list updates or an edit is discarded.
- The version shows at the foot of Settings.
- Vault has one theme, the dark one.

Security
- Security improvements.

### What is in this release

- `Vault-Setup-x64.exe`: the installer for 64-bit Windows. It installs Vault for the current user, with its app and the `vault` command. It asks for no administrator rights.
- `Vault-Setup-x64.exe.blockmap` and `latest.yml`: what the app reads to find and download updates. They are not meant to be opened.
- `vault-x64.zip` and `install.ps1`: the install from a console, without the app.
- `SHA256SUMS.txt`: the SHA-256 sum of each file above.

### Install

With the installer: download `Vault-Setup-x64.exe` and run it.

From a console, without the app, in PowerShell:

```
powershell -ExecutionPolicy Bypass -c "irm https://github.com/TXMSKA/Vault/releases/latest/download/install.ps1 | iex"
```

### Checksums

```
{{checksums}}
```

### Code signing

{{signing_en}}

## Español

### Novedades

Copiar
- Al pasar el puntero sobre un campo aparece Copiar; un clic en la fila copia el valor.
- Los valores no se pueden seleccionar, así que un clic siempre copia el valor completo.
- Mostrar y Ocultar ya no copian la contraseña, y se muestra un solo valor a la vez.
- Los valores copiados no quedan en el historial del portapapeles de Windows ni en el portapapeles en la nube.

Ventana
- Vault se abre con el tamaño que tenía al cerrarse, incluso maximizada.
- La ventana puede reducirse hasta 360 por 336.
- Con menos de 560 px de ancho, Vault muestra una sola columna con el botón Atrás. Desde 560 px, la lista y la entrada se muestran lado a lado.
- El borde de la lista se puede arrastrar. Vault conserva su ancho después de reiniciar.

Favoritas
- Las favoritas quedan al principio de la lista en cualquier filtro.

Pedidos
- Con Vault cerrado, un pedido de un agente abre una ventana pequeña propia.
- Rechazar y Aprobar lado a lado, con el tiempo restante arriba.
- Un pedido para ejecutar comandos muestra la carpeta donde se ejecutan.
- La ventana se cierra después de la última respuesta.

Claves de API
- ONEM1ND puede usar una clave de API cuando se permite en la clave, y pide aprobación una vez en Vault antes de la primera lectura, igual que Lyra.

Valores cortos
- Guardar un valor menor a 8 caracteres pide confirmación, porque Vault no puede garantizar que se oculte en la salida de los comandos. La entrada lo marca.

Pantallas más claras
- Nombres de opciones más cortos y menos líneas de texto.
- Espaciado uniforme en todas las pantallas.
- Cada control muestra cuando se presiona.
- El foco del teclado se mantiene en su lugar cuando la lista se actualiza o se descarta una edición.
- La versión se muestra al pie de Ajustes.
- Vault tiene un solo tema, el oscuro.

Seguridad
- Mejoras de seguridad.

### Qué incluye esta versión

- `Vault-Setup-x64.exe`: el instalador para Windows de 64 bits. Instala Vault para el usuario actual, con su app y el comando `vault`. No pide permisos de administrador.
- `Vault-Setup-x64.exe.blockmap` y `latest.yml`: lo que la app lee para encontrar y descargar actualizaciones. No están pensados para abrirse.
- `vault-x64.zip` y `install.ps1`: la instalación desde una consola, sin la app.
- `SHA256SUMS.txt`: la suma SHA-256 de cada archivo anterior.

### Instalación

Con el instalador: descargar `Vault-Setup-x64.exe` y ejecutarlo.

Desde una consola, sin la app, en PowerShell:

```
powershell -ExecutionPolicy Bypass -c "irm https://github.com/TXMSKA/Vault/releases/latest/download/install.ps1 | iex"
```

### Sumas de verificación

```
{{checksums}}
```

### Firma de código

{{signing_es}}
