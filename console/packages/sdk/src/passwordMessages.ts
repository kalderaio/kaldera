import { defineMessages } from "@openkaldera/i18n";

export const passwordMessages = defineMessages("sdk.password", {
  en: {
    current: "Current password",
    next: "New password",
    nextHint: "At least 12 characters. A few unrelated words are easy to remember and hard to guess.",
    repeat: "Repeat the new password",
    errShort: "Use at least 12 characters.",
    errLong: "This password is too long. Use at most 72 characters.",
    errRepeat: "The two passwords are not the same.",
    errSame: "Choose a password that differs from the current one.",
    errCurrent: "The current password is not right.",
    temporaryTitle: "Choose your own password",
    temporaryIntro: "You signed in with a temporary password. Set your own to go on; the temporary one stops working.",
    temporarySubmit: "Set password and continue",
  },
  id: {
    current: "Kata sandi saat ini",
    next: "Kata sandi baru",
    nextHint: "Minimal 12 karakter. Beberapa kata yang tidak berkaitan mudah diingat dan sulit ditebak.",
    repeat: "Ulangi kata sandi baru",
    errShort: "Gunakan minimal 12 karakter.",
    errLong: "Kata sandi ini terlalu panjang. Gunakan paling banyak 72 karakter.",
    errRepeat: "Kedua kata sandi tidak sama.",
    errSame: "Pilih kata sandi yang berbeda dari yang sekarang.",
    errCurrent: "Kata sandi saat ini tidak benar.",
    temporaryTitle: "Buat kata sandi Anda sendiri",
    temporaryIntro: "Anda masuk dengan kata sandi sementara. Buat kata sandi sendiri untuk melanjutkan; kata sandi sementara tidak berlaku lagi.",
    temporarySubmit: "Simpan kata sandi dan lanjutkan",
  },
});
