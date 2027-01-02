# Vault {{version}}

## English

### What's new

New design
- The app and vault.txmska.com share a new design, with layouts for phones, tablets and a phone held sideways.
- The app has a bar with Entries, Generator, Settings and Lock, and the generator has its own page.
- Lock answers at once, and the locked screen offers first the way that was used last.
- A one-time code entry can show its QR code to add it to another authenticator.
- A copied secret shows on its own button how long it stays on the clipboard.

Approving in advance
- A request can be allowed once, always, or together with every other request for a time that is chosen, up to 24 hours. An SSH connection allowed once covers that connection: until now one answer lasted until Vault locked. "Always" covers the same command with the same folder and variables, or the same key for the same program: anything else asks again.
- Locking by hand, restarting or closing Vault ends the permission for every request. Unlocking, exporting, erasing and changing the settings always ask.
- The time a confirmation stays valid and the time a request waits can be changed in Settings, Security, or with `vault settings`. Both are 15 minutes at first, belong to each device and cannot be changed from the web page.

Approvals
- A phone can approve requests from vault.txmska.com while Vault is unlocked on the device: commands to run, API keys, SSH connections, signatures and permission to import. A phone or tablet is paired in Settings, Devices, with a QR or a code, and can receive a notification when a request waits.
- A paired phone can also unlock Vault, once it is allowed on the device with the master password; a locked Vault contacts the relay only while a request waits.
- A program that was never allowed opens a request card the first time it asks for something, and goes on by itself once it is allowed. Until now it had to be allowed in Settings first.
- Each paired phone or tablet can be renamed in Settings, Devices, or with `vault phones rename`.
- On vault.txmska.com, tapping Requests while it is already open no longer makes the screen blink.
- An agent can ask for any entry except SSH and signing keys with a request card in Vault, with fields and files in one request. When an environment of that name already exists, saving updates its variables and adds the files.
- An app can ask to choose an existing API key from a searchable list, and is allowed for that key once it is chosen.
- After an unlock or an approval, the following requests are approved with one click until the confirmation time passes.
- With several requests waiting, Approve all lists them and approves them with one confirmation.
- With Windows Hello on, a request asks for it first, and the master password can be used instead.
- The request window keeps one size while Windows Hello is waiting.
- A request that finds Vault locked brings the unlock to the front, waits and then goes on, also when Vault is locked again meanwhile. The request of an SSH program that ended goes away by itself.

Keys
- SSH keys can be generated or imported (pasted or from a file). Vault runs its own SSH agent and signs the connection, so the key never leaves Vault.
- A key can be added to a server from the SSH config, or to a new server. Vault writes its own block in the config and never edits a block that was written by hand.
- Signing keys: an app can ask Vault to create a signing key and to sign a file with it. Each request is approved in Vault, and the private key never leaves Vault. The entry lists the signatures, with search and pages. A signing key is deleted only after a confirmation, since it cannot be restored.
- The servers that use an SSH key and the apps that may read an entry share one table. Revoke appears on the row under the pointer.

Vault and its entries
- An edit started while the list was still loading keeps what was typed. Until now it could be lost.
- The first screen offers Create new, Use existing and Use Cosmic.
- Entries are grouped as Key, Card, Note, Environment, SSH and signing keys, and the list can be filtered by them. Older vaults open as before.
- Favourites are now called pinned entries. A right click on a row opens its menu, with Edit, Pin and Delete, and Open for an entry with a website.
- A Key, a card, a note and an environment can hold files.
- Copying a field names that field in the message.
- Vault starts with Windows and keeps an icon in the notification area. A left click opens Vault.
- The master password can be changed in Settings, Security. The recovery key stays the same.
- Vault locks when Windows locks or goes to sleep, and after the idle time also with the main window open: only the person's own actions count. Closing a request window does not lock Vault.

Account, data and settings
- Settings is organised in Account, Security, Devices, Apps, Data and General. The account and sync are in Account.
- Apps lists the apps that ask to use Vault. Each one can be allowed or revoked there.
- Sync works with a Local folder that can be changed, together with Cosmic. Both receive the same data.
- When two devices change the same entry, the Account category shows the conflict. The other version can be restored or dismissed.
- Data in Settings has Export, an encrypted backup protected by its own password. It asks for the master password or Windows Hello, also while Vault is unlocked.
- Restore backup, also in Data, adds the entries of a Vault backup to the open vault and skips those already in it.
- Erase removes the vault and keeps Vault installed. It is in Settings, Data, and on the recovery screen of a locked Vault.
- Screens, dialogs, menus and messages open and close with short transitions.

The vault command
- New commands add, change, delete, list and generate (`add`, `edit`, `rm`, `list`, `generate`), save an attachment (`file get`), ask for an entry (`ask`), manage phones and SSH keys (`phones`, `ssh`), create and use signing keys (`signing`, `sign`), change the master password (`password change`), approve every waiting request (`approve --terminal --all`), revoke an app's key (`keys revoke`), erase the vault (`erase`) and check for a newer version (`update`).
- Typing `vault` alone in a terminal opens a full-screen view: the entries with search, each entry's fields, and a value shown for 20 seconds or copied for 30 seconds after Windows Hello or the master password.
- A password or another secret value is shown only after the master password or Windows Hello.
- The coding agent list names Grok Build instead of Cursor.

If Vault is synced, update it on every device before creating SSH entries or signing keys. A device on an earlier version stops syncing when it receives one, until it is updated; nothing is lost.

Linux
- There is a console version of Vault for 64-bit Linux with glibc: the background service and the `vault` command, installed for one person without sudo. It has no app window.
- On a server, `vault approve --terminal` in another terminal or a paired phone approves requests, and a Cosmic sign-in can be finished with a browser on another device by pasting the address that browser ends at.
- Linux has no Windows Hello, and Vault is not an SSH agent there yet.

### What is in this release

- `Vault-Setup-x64.exe`: the installer for 64-bit Windows. It installs Vault for the current user, with its app and the `vault` command. It asks for no administrator rights.
- `Vault-Setup-x64.exe.blockmap` and `latest.yml`: what the app reads to find and download updates. They are not meant to be opened.
- `vault-x64.zip` and `install.ps1`: the install from a console, without the app.
- `vault-linux-x64.tar.gz` and `install.sh`: the console version for Linux and its install script.
- `SHA256SUMS.txt`: the SHA-256 sum of each file above.

### Install

With the installer: download `Vault-Setup-x64.exe` and run it.

From a console, without the app, in PowerShell:

```
powershell -ExecutionPolicy Bypass -c "irm https://github.com/TXMSKA/Vault/releases/latest/download/install.ps1 | iex"
```

On Linux, in a terminal:

```
curl -fsSL https://github.com/TXMSKA/Vault/releases/latest/download/install.sh | sh
```

### Checksums

```
{{checksums}}
```

### Code signing

{{signing_en}}

## Español

### Novedades

Diseño nuevo
- La aplicación y vault.txmska.com comparten un diseño nuevo, adaptado a celulares, tablets y al celular en horizontal.
- La aplicación tiene una barra con Entradas, Generador, Ajustes y Bloquear, y el generador tiene su propia página.
- Bloquear responde al instante, y la pantalla de bloqueo ofrece primero la forma de desbloqueo que se usó la última vez.
- Una entrada con código de un solo uso puede mostrar su QR para agregarla a otro autenticador.
- Al copiar un secreto, el mismo botón muestra cuánto tiempo queda en el portapapeles.

Aprobar por adelantado
- Un pedido se puede permitir una vez, siempre, o junto con todos los demás durante un tiempo a elección, de hasta 24 horas. Una conexión SSH permitida una vez vale para esa conexión: hasta ahora una respuesta duraba hasta que Vault se bloqueaba. "Siempre" vale para el mismo comando con la misma carpeta y las mismas variables, o para la misma clave y el mismo programa: cualquier otra cosa se vuelve a preguntar.
- Bloquear a mano, reiniciar o cerrar Vault termina el permiso para todos los pedidos. Desbloquear, exportar, borrar y cambiar los ajustes siempre se preguntan.
- El tiempo que vale una confirmación y el tiempo que espera un pedido se cambian en Ajustes, Seguridad, o con `vault settings`. Al principio son 15 minutos, pertenecen a cada dispositivo y no se pueden cambiar desde la página web.

Aprobaciones
- Un celular puede aprobar pedidos desde vault.txmska.com mientras Vault está desbloqueado en el dispositivo: comandos para ejecutar, claves de API, conexiones SSH, firmas y el permiso de importar. El celular o la tablet se vincula en Ajustes, Dispositivos, con un QR o un código, y puede recibir una notificación cuando un pedido espera.
- Un celular vinculado también puede desbloquear Vault, una vez que se permite en el dispositivo con la contraseña maestra; Vault bloqueado se conecta al relay solo mientras un pedido espera.
- Un programa que nunca se permitió abre una tarjeta de pedido la primera vez que pide algo, y sigue solo cuando se lo permite. Hasta ahora había que permitirlo antes en Ajustes.
- Cada celular o tablet vinculado se puede renombrar en Ajustes, Dispositivos, o con `vault phones rename`.
- En vault.txmska.com, tocar Pedidos cuando ya está abierto no hace parpadear la pantalla.
- Un agente puede pedir cualquier entrada salvo claves SSH y de firma con una tarjeta de pedido en Vault, con campos y archivos en un mismo pedido. Cuando ya existe un entorno con ese nombre, al guardar se actualizan sus variables y se agregan los archivos.
- Una app puede pedir que se elija una clave de API existente en una lista con búsqueda, y queda permitida para esa clave al elegirla.
- Después de desbloquear o de aprobar, los pedidos siguientes se aprueban con un clic hasta que pasa el tiempo de confirmación.
- Cuando hay varios pedidos en espera, Aprobar todo los muestra en una lista y los aprueba con una sola confirmación.
- Con Windows Hello activado, un pedido lo solicita primero, y en su lugar se puede usar la contraseña maestra.
- La ventana de pedidos mantiene su tamaño mientras se espera a Windows Hello.
- Un pedido que encuentra Vault bloqueado trae el desbloqueo al frente, espera y después sigue, también si Vault se vuelve a bloquear mientras tanto. El pedido de un programa SSH que terminó se quita solo.

Claves
- Las claves SSH se pueden generar o importar (pegadas o desde un archivo). Vault tiene su propio agente SSH y firma la conexión, de modo que la clave no sale de Vault.
- Una clave se puede agregar a un servidor de la configuración SSH, o a un servidor nuevo. Vault escribe su propio bloque en la configuración y no modifica los bloques escritos a mano.
- Claves de firma: una app puede pedirle a Vault que cree una clave de firma y que firme un archivo con ella. Cada pedido se aprueba en Vault, y la clave privada no sale de Vault. La entrada muestra las firmas, con búsqueda y páginas. Una clave de firma se elimina solo después de confirmar, porque no se puede restaurar.
- Los servidores que usan una clave SSH y las apps que pueden leer una entrada comparten una tabla. Revocar aparece en la fila bajo el puntero.

Vault y sus entradas
- Una edición empezada mientras la lista se cargaba conserva lo escrito. Hasta ahora se podía perder.
- La primera pantalla ofrece Crear nueva, Usar existente y Usar Cosmic.
- Las entradas se agrupan en Clave, Tarjeta, Nota, Entorno, SSH y claves de firma, y la lista se puede filtrar por esos grupos. Las bóvedas anteriores se abren igual que antes.
- Las favoritas ahora se llaman destacadas. Con clic derecho sobre una fila se abre su menú, con Editar, Destacar y Eliminar, y Abrir en una entrada con sitio web.
- Una clave, una tarjeta, una nota y un entorno pueden contener archivos.
- Al copiar un campo, el mensaje lo nombra.
- Vault se inicia con Windows y mantiene un icono en el área de notificación. Un clic izquierdo abre Vault.
- La contraseña maestra se puede cambiar en Ajustes, Seguridad. La clave de recuperación sigue siendo la misma.
- Vault se bloquea cuando Windows se bloquea o se suspende, y pasado el tiempo de inactividad también con la ventana principal abierta: solo cuentan las acciones de la persona. Cerrar una ventana de pedidos no bloquea Vault.

Cuenta, datos y ajustes
- Ajustes se organiza en Cuenta, Seguridad, Dispositivos, Apps, Datos y General. La cuenta y la sincronización están en Cuenta.
- Apps muestra las apps que piden usar Vault. Ahí se puede permitir o revocar cada una.
- La sincronización funciona con una carpeta Local que se puede cambiar, junto con Cosmic. Ambos reciben los mismos datos.
- Cuando dos dispositivos cambian la misma entrada, la categoría Cuenta muestra el conflicto. La otra versión se puede restaurar o descartar.
- Datos, en Ajustes, incluye Exportar, una copia cifrada protegida con su propia contraseña. Pide la contraseña maestra o Windows Hello, también con Vault desbloqueado.
- Restaurar copia, también en Datos, agrega las entradas de una copia de Vault a la bóveda abierta y omite las que ya están.
- Borrar elimina la bóveda y mantiene Vault instalado. Está en Ajustes, Datos, y en la pantalla de recuperación con Vault bloqueado.
- Las pantallas, los diálogos, los menús y los mensajes se abren y se cierran con transiciones breves.

El comando vault
- Hay comandos nuevos para agregar, cambiar, borrar, listar y generar (`add`, `edit`, `rm`, `list`, `generate`), guardar un adjunto (`file get`), pedir una entrada (`ask`), administrar celulares y claves SSH (`phones`, `ssh`), crear y usar claves de firma (`signing`, `sign`), cambiar la contraseña maestra (`password change`), aprobar todos los pedidos que esperan (`approve --terminal --all`), quitar a una app el acceso a una clave (`keys revoke`), borrar la bóveda (`erase`) y comprobar si hay una versión más nueva (`update`).
- Al escribir `vault` solo en una terminal se abre una vista a pantalla completa: las entradas con búsqueda, los campos de cada entrada y un valor que se muestra 20 segundos o se copia por 30 segundos después de Windows Hello o la contraseña maestra.
- Una contraseña u otro valor secreto se muestra solo después de la contraseña maestra o Windows Hello.
- La lista de agentes de programación nombra Grok Build en lugar de Cursor.

Si Vault está sincronizado, conviene actualizarlo en todos los dispositivos antes de crear entradas SSH o claves de firma. Un dispositivo con una versión anterior deja de sincronizar al recibir una, hasta que se actualiza; no se pierde nada.

Linux
- Hay una versión de consola de Vault para Linux de 64 bits con glibc: el servicio en segundo plano y el comando `vault`, instalados para una sola persona y sin sudo. No tiene ventana de aplicación.
- En un servidor, los pedidos se aprueban con `vault approve --terminal` en otra terminal o desde un celular vinculado, y el inicio de sesión en Cosmic se puede terminar con un navegador en otro dispositivo, pegando la dirección en la que ese navegador termina.
- En Linux no hay Windows Hello, y Vault todavía no es un agente SSH.

### Qué incluye esta versión

- `Vault-Setup-x64.exe`: el instalador para Windows de 64 bits. Instala Vault para el usuario actual, con su app y el comando `vault`. No pide permisos de administrador.
- `Vault-Setup-x64.exe.blockmap` y `latest.yml`: lo que la app lee para encontrar y descargar actualizaciones. No están pensados para abrirse.
- `vault-x64.zip` y `install.ps1`: la instalación desde una consola, sin la app.
- `vault-linux-x64.tar.gz` y `install.sh`: la versión de consola para Linux y su script de instalación.
- `SHA256SUMS.txt`: la suma SHA-256 de cada archivo anterior.

### Instalación

Con el instalador: descargar `Vault-Setup-x64.exe` y ejecutarlo.

Desde una consola, sin la app, en PowerShell:

```
powershell -ExecutionPolicy Bypass -c "irm https://github.com/TXMSKA/Vault/releases/latest/download/install.ps1 | iex"
```

En Linux, en una terminal:

```
curl -fsSL https://github.com/TXMSKA/Vault/releases/latest/download/install.sh | sh
```

### Sumas de verificación

```
{{checksums}}
```

### Firma de código

{{signing_es}}
