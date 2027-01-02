export type Language = 'es' | 'en';

export const LANGUAGE_NAMES: Record<Language, string> = {
  es: 'Español',
  en: 'English',
};

export interface AppTranslations {
  readonly app: {
    readonly title: string;
    readonly languageLabel: string;
    readonly p2pActive: string;
    readonly p2pConnecting: string;
    readonly p2pReconnecting: string;
    readonly notPaired: string;
  };
  readonly identity: {
    readonly title: string;
    readonly copyButton: string;
    readonly copyAriaLabel: string;
    readonly copied: string;
    readonly copyFailed: string;
    readonly shareButton: string;
    readonly shareAriaLabel: string;
    readonly linkCopied: string;
    readonly shareFailed: string;
    readonly connecting: string;
    readonly online: string;
    readonly offline: string;
  };
  readonly connect: {
    readonly title: string;
    readonly inputLabel: string;
    readonly inputPlaceholder: string;
    readonly submitButton: string;
    readonly waitingResponse: string;
    readonly cancelRequest: string;
    readonly connectedWith: string;
    readonly settingUpConnection: string;
    readonly reconnecting: string;
    readonly reconnectingHint: string;
    readonly disconnectButton: string;
  };
  readonly incomingPair: {
    readonly title: string;
    /** `{name}` is the requester's alias. */
    readonly body: string;
    readonly acceptButton: string;
    readonly rejectButton: string;
  };
  readonly incomingTransfer: {
    readonly title: string;
    /** `{name}` is the sender's alias. */
    readonly wantsToSendSingular: string;
    /** `{name}` is the sender's alias, `{count}` the number of files. */
    readonly wantsToSendPlural: string;
    readonly unknownSender: string;
    readonly totalSize: string;
    readonly saveToChosenFile: string;
    readonly saveToChosenFolder: string;
    readonly saveToChosenFiles: string;
    readonly saveAsDownload: string;
    readonly perFileDestinations: string;
    readonly chooseDestination: string;
    /** `{name}` is the file name. */
    readonly chooseDestinationFor: string;
    /** `{required}` and `{available}` are formatted sizes. */
    readonly diskSpaceNeeded: string;
    /** `{files}` lists the large in-memory files as "name (size)". */
    readonly memoryWarning: string;
    readonly acceptFailed: string;
    readonly acceptButton: string;
    readonly rejectButton: string;
  };
  readonly files: {
    readonly dropzonePaired: string;
    readonly dropzoneUnpaired: string;
    readonly selectFilesButton: string;
    readonly selectedFiles: string;
    readonly totalLabel: string;
    /** `{name}` is the file name. */
    readonly removeFile: string;
    readonly sendButton: string;
    readonly sendingButton: string;
  };
  readonly transfers: {
    readonly title: string;
    readonly clearFinished: string;
    readonly sending: string;
    readonly receiving: string;
    readonly statusCompleted: string;
    readonly statusWaitingApproval: string;
    readonly statusCancelled: string;
    readonly statusFailed: string;
    readonly statusSaving: string;
    readonly statusQueued: string;
    readonly statusPaused: string;
    /** `{done}` and `{total}` are formatted sizes. */
    readonly bytesProgress: string;
    /** `{time}` is a formatted duration. */
    readonly timeLeft: string;
    /** `{name}` is the file name. */
    readonly cancel: string;
  };
  readonly errors: {
    readonly peerDeclined: string;
    readonly peerDisconnected: string;
    readonly peerUnavailable: string;
    readonly requestCancelled: string;
    readonly invalidState: string;
    readonly notPaired: string;
    readonly invalidMessage: string;
    readonly signalingOffline: string;
    readonly p2pFailed: string;
    readonly connectionLost: string;
    readonly genericError: string;
    readonly protocolVersionMismatch: string;
    readonly exportFailed: string;
    readonly diskFull: string;
    readonly peerDiskFull: string;
    readonly rateLimited: string;
    readonly serverBusy: string;
    readonly aliasReplaced: string;
    readonly requestTimedOut: string;
    readonly invalidOffer: string;
    readonly tooManyFiles: string;
    readonly fileUnreadable: string;
  };
}

export const translations: Record<Language, AppTranslations> = {
  es: {
    app: {
      title: 'RialtoSend',
      languageLabel: 'Idioma',
      p2pActive: 'Conexión directa activa',
      p2pConnecting: 'Conectando…',
      p2pReconnecting: 'Reconectando…',
      notPaired: 'Sin emparejar',
    },
    identity: {
      title: 'Tu alias',
      copyButton: 'Copiar',
      copyAriaLabel: 'Copiar tu alias',
      copied: 'Nombre copiado al portapapeles',
      copyFailed: 'No se pudo copiar',
      shareButton: 'Compartir',
      shareAriaLabel: 'Compartir enlace con tu alias',
      linkCopied: 'Enlace copiado al portapapeles',
      shareFailed: 'No se pudo compartir',
      connecting: 'Conectando al servidor…',
      online: 'En línea',
      offline: 'Sin conexión',
    },
    connect: {
      title: 'Conectar con otro dispositivo',
      inputLabel: 'Alias del otro dispositivo',
      inputPlaceholder: 'Red Strawberry#022331',
      submitButton: 'Conectar',
      waitingResponse: 'Esperando respuesta…',
      cancelRequest: 'Cancelar',
      connectedWith: 'Conectado con',
      settingUpConnection: 'Estableciendo conexión directa…',
      reconnecting: 'Reconectando…',
      reconnectingHint: 'Las transferencias continuarán cuando vuelva la conexión.',
      disconnectButton: 'Desconectar',
    },
    incomingPair: {
      title: 'Solicitud de conexión',
      body: '{name} quiere conectarse contigo.',
      acceptButton: 'Aceptar',
      rejectButton: 'Rechazar',
    },
    incomingTransfer: {
      title: 'Archivos entrantes',
      wantsToSendSingular: '{name} quiere enviarte 1 archivo.',
      wantsToSendPlural: '{name} quiere enviarte {count} archivos.',
      unknownSender: 'El otro dispositivo',
      totalSize: 'Tamaño total',
      diskSpaceNeeded: 'Espacio libre necesario',
      saveToChosenFile: 'Al aceptar, elige dónde guardar el archivo.',
      saveToChosenFolder: 'Al aceptar, elige una carpeta para los archivos.',
      saveToChosenFiles: 'Elige dónde guardar cada archivo antes de aceptar.',
      saveAsDownload: 'Cada archivo se descarga al terminar.',
      perFileDestinations: 'Elegir destino de cada archivo',
      chooseDestination: 'Elegir',
      chooseDestinationFor: 'Elegir destino de {name}',
      memoryWarning: 'Estos archivos son muy grandes para este navegador y la página podría cerrarse: {files}.',
      acceptFailed: 'No se pudo preparar el archivo de destino. Inténtalo de nuevo o rechaza la transferencia.',
      acceptButton: 'Aceptar',
      rejectButton: 'Rechazar',
    },
    files: {
      dropzonePaired: 'Arrastra archivos aquí',
      dropzoneUnpaired: 'Conecta con otro dispositivo para enviar archivos',
      selectFilesButton: 'Elegir archivos',
      selectedFiles: 'Archivos seleccionados',
      totalLabel: 'Total',
      removeFile: 'Quitar {name}',
      sendButton: 'Enviar',
      sendingButton: 'Enviando…',
    },
    transfers: {
      title: 'Transferencias',
      clearFinished: 'Quitar terminadas',
      sending: 'Enviando',
      receiving: 'Recibiendo',
      statusCompleted: 'Completado',
      statusWaitingApproval: 'Esperando aceptación',
      statusCancelled: 'Cancelado',
      statusFailed: 'Error',
      statusSaving: 'Guardando…',
      statusQueued: 'En cola',
      statusPaused: 'En pausa',
      bytesProgress: '{done} de {total}',
      timeLeft: 'quedan {time}',
      cancel: 'Cancelar {name}',
    },
    errors: {
      peerDeclined: 'El otro dispositivo rechazó la solicitud.',
      peerDisconnected: 'El otro dispositivo se desconectó.',
      peerUnavailable: 'Ese alias no está conectado o ya está emparejado. Comprueba el alias.',
      requestCancelled: 'El otro dispositivo canceló la solicitud.',
      invalidState: 'Esa acción no está disponible ahora. Recarga la página si se repite.',
      notPaired: 'La conexión con el otro dispositivo ya no existe.',
      invalidMessage: 'El servidor rechazó el mensaje. Recarga la página.',
      signalingOffline: 'Sin conexión con el servidor. Se reintentará automáticamente.',
      p2pFailed: 'No se pudo establecer una conexión directa entre estas redes. Prueba con otra red, por ejemplo la misma Wi-Fi.',
      connectionLost: 'Se perdió la conexión directa con el otro dispositivo.',
      genericError: 'Algo salió mal. Recarga la página.',
      protocolVersionMismatch: 'El otro dispositivo usa otra versión de la app. Recarga la página en los dos dispositivos.',
      exportFailed: 'No se pudo guardar donde elegiste, así que se ha descargado.',
      diskFull: 'No queda espacio en el disco. Libera espacio y pide que te lo vuelvan a enviar.',
      peerDiskFull: 'El otro dispositivo se ha quedado sin espacio.',
      rateLimited: 'Demasiadas solicitudes seguidas. Espera un minuto y vuelve a intentarlo.',
      serverBusy: 'El servidor está lleno ahora mismo. Se reintentará automáticamente.',
      aliasReplaced: 'Tu alias se ha abierto en otra conexión, así que aquí tienes uno nuevo.',
      requestTimedOut: 'La solicitud caducó sin respuesta.',
      invalidOffer: 'El envío no es válido y se ha rechazado.',
      tooManyFiles: 'Puedes enviar hasta 10 000 archivos a la vez.',
      fileUnreadable: 'No se pudo leer el archivo. Comprueba que no se ha movido ni modificado y envíalo de nuevo.',
    },
  },
  en: {
    app: {
      title: 'RialtoSend',
      languageLabel: 'Language',
      p2pActive: 'Direct connection active',
      p2pConnecting: 'Connecting…',
      p2pReconnecting: 'Reconnecting…',
      notPaired: 'Not paired',
    },
    identity: {
      title: 'Your alias',
      copyButton: 'Copy',
      copyAriaLabel: 'Copy your alias',
      copied: 'Name copied to clipboard',
      copyFailed: 'Copy failed',
      shareButton: 'Share',
      shareAriaLabel: 'Share a link with your alias',
      linkCopied: 'Link copied to clipboard',
      shareFailed: 'Could not share',
      connecting: 'Connecting to the server…',
      online: 'Online',
      offline: 'Offline',
    },
    connect: {
      title: 'Connect to another device',
      inputLabel: "Other device's alias",
      inputPlaceholder: 'Red Strawberry#022331',
      submitButton: 'Connect',
      waitingResponse: 'Waiting for response…',
      cancelRequest: 'Cancel',
      connectedWith: 'Connected to',
      settingUpConnection: 'Setting up direct connection…',
      reconnecting: 'Reconnecting…',
      reconnectingHint: 'Transfers will continue when the connection returns.',
      disconnectButton: 'Disconnect',
    },
    incomingPair: {
      title: 'Connection request',
      body: '{name} wants to connect with you.',
      acceptButton: 'Accept',
      rejectButton: 'Decline',
    },
    incomingTransfer: {
      title: 'Incoming files',
      wantsToSendSingular: '{name} wants to send you 1 file.',
      wantsToSendPlural: '{name} wants to send you {count} files.',
      unknownSender: 'The other device',
      totalSize: 'Total size',
      diskSpaceNeeded: 'Free space needed',
      saveToChosenFile: 'When you accept, choose where to save the file.',
      saveToChosenFolder: 'When you accept, choose a folder for the files.',
      saveToChosenFiles: 'Choose where to save each file before accepting.',
      saveAsDownload: 'Each file downloads when it finishes.',
      perFileDestinations: 'Choose a destination for each file',
      chooseDestination: 'Choose',
      chooseDestinationFor: 'Choose a destination for {name}',
      memoryWarning: 'These files are too large for this browser and the page may close: {files}.',
      acceptFailed: 'Could not prepare the destination file. Try again or decline the transfer.',
      acceptButton: 'Accept',
      rejectButton: 'Decline',
    },
    files: {
      dropzonePaired: 'Drop files here',
      dropzoneUnpaired: 'Connect to another device to send files',
      selectFilesButton: 'Choose files',
      selectedFiles: 'Selected files',
      totalLabel: 'Total',
      removeFile: 'Remove {name}',
      sendButton: 'Send',
      sendingButton: 'Sending…',
    },
    transfers: {
      title: 'Transfers',
      clearFinished: 'Clear finished',
      sending: 'Sending',
      receiving: 'Receiving',
      statusCompleted: 'Completed',
      statusWaitingApproval: 'Waiting for approval',
      statusCancelled: 'Cancelled',
      statusFailed: 'Failed',
      statusSaving: 'Saving…',
      statusQueued: 'Queued',
      statusPaused: 'Paused',
      bytesProgress: '{done} of {total}',
      timeLeft: '{time} left',
      cancel: 'Cancel {name}',
    },
    errors: {
      peerDeclined: 'The other device declined the request.',
      peerDisconnected: 'The other device disconnected.',
      peerUnavailable: 'That alias is not online or is already paired. Check the alias.',
      requestCancelled: 'The other device cancelled the request.',
      invalidState: 'That action is not available right now. Reload the page if it happens again.',
      notPaired: 'The connection to the other device no longer exists.',
      invalidMessage: 'The server rejected the message. Reload the page.',
      signalingOffline: 'No connection to the server. It will retry automatically.',
      p2pFailed: 'Could not set up a direct connection between these networks. Try another network, for example the same Wi-Fi.',
      connectionLost: 'The direct connection to the other device was lost.',
      genericError: 'Something went wrong. Reload the page.',
      protocolVersionMismatch: 'The other device runs a different version of the app. Reload the page on both devices.',
      exportFailed: 'Could not save where you chose, so the file was downloaded instead.',
      diskFull: 'The disk is full. Free up space and ask for the files again.',
      peerDiskFull: 'The other device ran out of space.',
      rateLimited: 'Too many requests in a row. Wait a minute and try again.',
      serverBusy: 'The server is full right now. It will retry automatically.',
      aliasReplaced: 'Your alias was opened in another connection, so you have a new one here.',
      requestTimedOut: 'The request expired without an answer.',
      invalidOffer: 'The transfer was invalid and was rejected.',
      tooManyFiles: 'You can send up to 10,000 files at a time.',
      fileUnreadable: 'Could not read the file. Check that it was not moved or changed, then send it again.',
    },
  },
};

/** Replaces `{key}` placeholders in a translated string. */
export function format(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) => (key in values ? String(values[key]) : match));
}
