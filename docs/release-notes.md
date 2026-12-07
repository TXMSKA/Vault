# Vault {{version}}

## English

### What's new

- An entry can have its own icon: one of 24 symbols in any colour, or an image. It is chosen beside the name when the entry is edited.
- A value is copied as soon as it is clicked.
- In a narrow window, an entry shows its name on one line, and Edit and Delete as icons.

If Vault is synced, update it on every computer before choosing icons. Earlier versions cannot sync an entry that has one.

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

- Una entrada puede tener su propio ícono: uno de 24 símbolos en cualquier color, o una imagen. Se elige junto al nombre al editar la entrada.
- Un valor se copia en el momento en que se hace clic.
- En una ventana angosta, la entrada muestra su nombre en una sola línea, y Editar y Eliminar como íconos.

Si Vault está sincronizado, conviene actualizarlo en todas las computadoras antes de elegir íconos. Las versiones anteriores no pueden sincronizar una entrada que tenga uno.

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
