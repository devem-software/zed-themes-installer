# Zed Themes Installer

Extensión híbrida para [Zed](https://zed.dev) que permite explorar e instalar temas directamente desde [zed-themes.com](https://zed-themes.com/), tanto mediante el **Agente de Zed (MCP)** como mediante **Slash Commands sin necesidad de configurar ningún proveedor de IA**.

## Instalación

1. Clona este repositorio:
   ```bash
   git clone [https://github.com/tu-usuario/zed-themes-installer.git](https://github.com/tu-usuario/zed-themes-installer.git)
   ```
2. Abre Zed, ejecuta **`zed: extensions`** desde la paleta de comandos (`Ctrl+Shift+P` o `Cmd+Shift+P`), haz clic en **Install Dev Extension** y selecciona la carpeta `zed-themes-installer`.

---

## Modo 1: Con el Agente de Zed (MCP — Sin enlaces simbólicos)

Si tienes un modelo configurado en el panel del Agente (`Ctrl+?` o `Cmd+?`), pídele directamente en lenguaje natural:

- *"Lista los temas disponibles en zed-themes.com"*
- *"Busca temas oscuros en zed-themes.com"*
- *"Instala el tema `<slug>` desde zed-themes.com"*

El servidor MCP descarga el archivo `.json` directamente en tu carpeta global de temas de Zed (`~/.config/zed/themes/` en Linux).

---

## Modo 2: Sin proveedor de IA (Slash Command directo)

Si no usas modelos de IA en Zed, puedes ejecutar la extensión directamente desde un **Text Thread**:

1. Conecta una sola vez la carpeta de descarga de la extensión con la carpeta de temas de Zed:
   - **Linux:**
     ```bash
     mkdir -p ~/.local/share/zed/extensions/work/zed-themes-installer/themes ~/.config/zed/themes
     ln -s ~/.local/share/zed/extensions/work/zed-themes-installer/themes ~/.config/zed/themes/zed-themes-gallery
     ```
   - **Windows (PowerShell como Administrador):**
     ```powershell
     New-Item -ItemType Directory -Force -Path "$env:LOCALAPPDATA\Zed\extensions\work\zed-themes-installer\themes", "$env:APPDATA\Zed\themes"
     New-Item -ItemType SymbolicLink -Path "$env:APPDATA\Zed\themes\zed-themes-gallery" -Target "$env:LOCALAPPDATA\Zed\extensions\work\zed-themes-installer\themes"
     ```
2. En Zed, abre la paleta de comandos (`Ctrl+Shift+P` o `Cmd+Shift+P`) y ejecuta **`agent: new text thread`**.
3. Ejecuta `/zed-themes listar` (o `/zed-themes listar dark`) y luego `/zed-themes instalar <slug>`.

---

## Activar un tema instalado

Presiona `Ctrl+K Ctrl+T` (`Cmd+K Cmd+T` en macOS) y selecciona el nombre del tema recién instalado.
