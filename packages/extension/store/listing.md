# Store listing

The captures, 1280 by 800, are in `captures/` in both languages. `node packages/extension/test/walk.mjs` makes them again.

## Single purpose

**English.** Fill in and save the passwords kept by the Vault app on this device.

**Español.** Completar y guardar las claves que guarda la app Vault en este dispositivo.

## Description

### English

Vault for the browser fills in your logins from Vault, the password manager installed on your computer.

- A keyhole in each sign-in field opens the list of logins of that site, on every page of it.
- One press fills the username, the password or the one-time code. Nothing is sent for you.
- Offers to save a new login, or to update one whose password changed, with Undo.
- Warns before a login is used on another site.
- A popup to search, copy, add and generate strong passwords.

It needs the Vault app for Windows or Linux. It has no account of its own, no server and no tracking.

### Español

Vault para el navegador completa las claves guardadas en Vault, el administrador de contraseñas instalado en el dispositivo.

- Una cerradura en cada campo de ingreso abre la lista de claves del sitio, en todas sus páginas.
- Un toque completa el usuario, la clave o el código de un solo uso. El formulario no se envía solo.
- Ofrece guardar una clave nueva, o actualizar la que cambió, con la opción de deshacer.
- Avisa antes de usar una clave en otro sitio.
- Una ventana para buscar, copiar, agregar y generar claves seguras.

Necesita la app Vault para Windows o Linux. No tiene cuenta propia, ni servidor, ni seguimiento.

## Why each permission

| Permission | English | Español |
| --- | --- | --- |
| `nativeMessaging` | Talk to the Vault app installed on the device, which holds the passwords. | Hablar con la app Vault instalada en el dispositivo, que guarda las claves. |
| `storage` | Remember the sites where Vault is paused or never saves, and the generator's options. | Recordar los sitios donde Vault está en pausa o nunca guarda, y las opciones del generador. |
| `privacy` (optional) | Turn off the browser's own saving of passwords, only when the person asks for it in the settings. | Desactivar el guardado de claves del navegador, solo cuando se pide en los ajustes. |
| Access to `http` and `https` sites (content script) | Find the fields of a sign-in on whatever site it is, to draw the keyhole and fill them. | Encontrar los campos de ingreso en cualquier sitio, para dibujar la cerradura y completarlos. |

No remote code: everything the extension runs is inside its package.

## Privacy

### English

The extension reads, on the pages you visit, the fields of sign-in forms: which there are and, when a form is sent,
the username and password written in it, to offer to save or update them. It reads the address of the page to show
the logins of that site. All of it goes only to the Vault app on the same device; nothing leaves the device through
the extension, and nothing is collected, sold or shared. A saved password or code goes only to the page chosen, after
a press on its row. The extension stores no name, address or password: only the sites where it is paused or never
saves, and the generator's options. Site pictures shown in its lists come from Vault and are kept in memory only.

### Español

La extensión lee, en las páginas visitadas, los campos de los formularios de ingreso: cuáles hay y, cuando se envía
un formulario, el usuario y la clave escritos, para ofrecer guardarlos o actualizarlos. Lee la dirección de la página
para mostrar las claves de ese sitio. Todo va únicamente a la app Vault del mismo dispositivo; nada sale del
dispositivo a través de la extensión, y nada se recopila, se vende ni se comparte. Una clave o un código guardado va
solo a la página elegida, después de tocar su fila. La extensión no guarda nombres, direcciones ni claves: solo los
sitios donde está en pausa o nunca guarda, y las opciones del generador. Las imágenes de los sitios que se ven en sus
listas llegan desde Vault y quedan solo en memoria.
