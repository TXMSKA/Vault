/** The words of the dialog that changes the master password. The Spanish side is impersonal: infinitives, no voseo and no tuteo. */
export const enPassword = {
  passwordChangeTitle: "Change master password", passwordChangeAction: "Change",
  passwordChangeDetail: "The recovery key stays the same.",
  passwordChangeBody: "Type the current master password, then the new one twice.",
  passwordCurrent: "Current master password", passwordNew: "New master password", passwordNewRepeat: "Repeat the new password",
  passwordChangeSubmit: "Change password", passwordSame: "The new password has to be different from the current one.",
  passwordChanged: "The master password was changed.",
};
export type PasswordDictionary = typeof enPassword;
export const esPassword: PasswordDictionary = {
  passwordChangeTitle: "Cambiar la contraseña maestra", passwordChangeAction: "Cambiar",
  passwordChangeDetail: "La clave de recuperación no cambia.",
  passwordChangeBody: "Escribir la contraseña maestra actual y, después, la nueva dos veces.",
  passwordCurrent: "Contraseña maestra actual", passwordNew: "Contraseña maestra nueva", passwordNewRepeat: "Repetir la contraseña nueva",
  passwordChangeSubmit: "Cambiar contraseña", passwordSame: "La contraseña nueva debe ser distinta de la actual.",
  passwordChanged: "Se cambió la contraseña maestra.",
};
