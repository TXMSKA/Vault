import { windows } from "./copy.ts";

/** The words for the codes the newer commands can fail with. Each says what could not be done and what to do next. */
export const extraMessages: Record<string, [string, string]> = {
  wrong_password: ["That master password is wrong. Nothing was changed.", "Esa contraseña maestra no es correcta. No se cambió nada."],
  not_ready: ["This phone has not set up unlocking. On the phone, turn on Unlock Vault in Settings and run the command again.", "Este celular no tiene el desbloqueo preparado. Activar «Desbloquear Vault» en los Ajustes del celular y volver a ejecutar el comando."],
  password_mismatch: ["The two copies of the new password differ. Nothing was changed.", "Las dos copias de la contraseña nueva no coinciden. No se cambió nada."],
  password_same: ["The new password is the same as the current one. Nothing was changed.", "La contraseña nueva es igual a la actual. No se cambió nada."],
  proof_required: windows
    ? ["This needs the master password or Windows Hello, typed in a terminal by the person. Nothing was changed.", "Esto necesita la contraseña maestra o Windows Hello, escritos en una terminal por la persona. No se cambió nada."]
    : ["This needs the master password, typed in a terminal by the person. Nothing was changed.", "Esto necesita la contraseña maestra, escrita en una terminal por la persona. No se cambió nada."],
  ambiguous: ["More than one entry has that name. Use its id (vault list shows it).", "Hay más de una entrada con ese nombre. Usar su id (vault list lo muestra)."],
  not_ssh: ["That entry is not an SSH key.", "Esa entrada no es una clave SSH."],
  signing_entry: ["Signing keys are made and used by programs that ask Vault, not edited here.", "Las claves de firma las crean y usan los programas que se lo piden a Vault; no se editan aquí."],
  secret_on_line: ["A secret value is not typed in the command, where the shell would keep it. Use --secret <name> to type it hidden.", "Un valor secreto no se escribe en el comando, donde la terminal lo guardaría. Usar --secret <nombre> para escribirlo oculto."],
  file_exists: ["A file already exists at that destination. Nothing was overwritten.", "Ya existe un archivo en ese destino. No se sobrescribió nada."],
  ssh_native: ["Vault is already this device's SSH agent, so no server needs to be set.", "Vault ya es el agente SSH de este dispositivo, así que no hace falta configurar servidores."],
  ssh_busy: ["Another program is already the SSH agent and Vault has no channel of its own. Turn the other agent off to use Vault for SSH.", "Otro programa ya hace de agente SSH y Vault no tiene un canal propio. Hay que apagar el otro agente para usar Vault con SSH."],
  ssh_passphrase: ["The key has a passphrase. Run the command again with --passphrase.", "La clave tiene una frase de contraseña. Volver a ejecutar el comando con --passphrase."],
  ssh_wrong: ["The passphrase of the key is incorrect.", "La frase de contraseña de la clave es incorrecta."],
  ssh_invalid: ["This is not a valid private key.", "Esta no es una clave privada válida."],
  ssh_short: ["RSA keys need at least 2048 bits.", "Las claves RSA necesitan al menos 2048 bits."],
  ssh_unsupported: ["Use an Ed25519 or RSA key in OpenSSH or PEM format.", "Usar una clave Ed25519 o RSA en formato OpenSSH o PEM."],
  ssh_host_invalid: ["A server name is one word without spaces.", "El nombre de un servidor es una sola palabra, sin espacios."],
  ssh_host_taken: ["A server with that name already exists.", "Ya hay un servidor con ese nombre."],
  ssh_address_invalid: ["The server address is not valid.", "La dirección del servidor no es válida."],
  ssh_user_invalid: ["The server user is not valid.", "El usuario del servidor no es válido."],
  ssh_order: ["Another rule in the SSH config picks the agent for this server. Nothing was changed.", "Otra regla de la configuración SSH elige el agente de este servidor. No se cambió nada."],
  ssh_config: ["The SSH config has an error. Nothing was changed.", "La configuración SSH tiene un error. No se cambió nada."],
  project_taken: ["An environment with that name already exists.", "Ya existe un entorno con ese nombre."],
  erase_word: ["The word typed did not match. Nothing was erased.", "La palabra escrita no coincide. No se borró nada."],
  erase_changed: ["Vault changed while the erase was prepared. Run vault erase again. Nothing was erased.", "Vault cambió mientras se preparaba el borrado. Volver a ejecutar vault erase. No se borró nada."],
};
