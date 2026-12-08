# Vault {{version}}

## English

### What's new

- The three dots menu is reorganised: Generator, Sync, Import, Settings, Updates and Lock.
- Generator makes a password and copies it without creating an entry. The copy clears after 30 seconds.
- Updates looks for a new version when it is pressed. While one is ready to install, the three dots carry a dot and the menu starts with Update.
- Lock is now in the menu, and the tips are in Settings.
- A one-time code that could not be read is asked for again by itself.
- A long web address uses the whole width of a narrow window.
- The empty vault message goes away when entries arrive from another app or by sync.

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

- El menú de los tres puntos se reorganizó: Generador, Sincronización, Importar, Ajustes, Actualizaciones y Bloquear.
- Generador crea una contraseña y la copia sin crear una entrada. La copia se borra a los 30 segundos.
- Actualizaciones busca una versión nueva al presionarla. Mientras hay una lista para instalar, los tres puntos muestran un punto y el menú empieza con Actualizar.
- Bloquear está ahora en el menú, y los consejos, en Ajustes.
- Un código de un solo uso que no se pudo leer se vuelve a pedir solo.
- Una dirección web larga usa todo el ancho de una ventana angosta.
- El mensaje de bóveda vacía desaparece cuando llegan entradas desde otra app o por la sincronización.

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
