import { defineMessages } from "@openkaldera/app-sdk";

export const notebooksMessages = defineMessages("app.notebooks", {
  en: {
    appName: "Notebooks",
    appDescription: "A JupyterLab of your own, reaching the platform's data through its APIs, with your access.",
    title: "Notebooks",
    description: "Python notebooks on your own server. They read and write platform data as you, through the platform's APIs.",
    refusedTitle: "The notebook hub did not accept your sign-in",
    refusedBody: "You may not have access to Notebooks, or your account has expired. Ask an administrator. ({reason})",
    retry: "Try again",
    frameTitle: "JupyterLab",
    notSetUpTitle: "Notebooks are not set up on this platform",
    notSetUpBody: "An administrator sets the notebook hub's address when the console is built.",
  },
  id: {
    appName: "Notebook",
    appDescription: "JupyterLab milik Anda sendiri, membaca data platform melalui API-nya, dengan akses Anda.",
    title: "Notebook",
    description: "Notebook Python di server Anda sendiri. Notebook membaca dan menulis data platform sebagai Anda, melalui API platform.",
    refusedTitle: "Hub notebook tidak menerima proses masuk Anda",
    refusedBody: "Anda mungkin tidak memiliki akses ke Notebook, atau akun Anda sudah kedaluwarsa. Hubungi administrator. ({reason})",
    retry: "Coba lagi",
    frameTitle: "JupyterLab",
    notSetUpTitle: "Notebook belum disiapkan di platform ini",
    notSetUpBody: "Administrator menetapkan alamat hub notebook saat konsol dibangun.",
  },
});
