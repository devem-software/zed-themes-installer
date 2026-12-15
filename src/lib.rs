use std::{env, fs};
use zed_extension_api::{self as zed, Command, ContextServerId, Project, Result};

const SERVER_SCRIPT: &str = include_str!("../mcp/server.mjs");
const SERVER_FILENAME: &str = "server.mjs";

struct ZedThemesExtension;

impl zed::Extension for ZedThemesExtension {
    fn new() -> Self {
        Self
    }

    fn context_server_command(
        &mut self,
        _context_server_id: &ContextServerId,
        _project: &Project,
    ) -> Result<Command> {
        fs::write(SERVER_FILENAME, SERVER_SCRIPT)
            .map_err(|e| format!("Error al preparar {SERVER_FILENAME}: {e}"))?;

        let script_path = env::current_dir()
            .map_err(|e| format!("Error al obtener directorio de trabajo: {e}"))?
            .join(SERVER_FILENAME);

        let node_path = zed::node_binary_path()?;

        Ok(Command {
            command: node_path,
            args: vec![script_path.to_string_lossy().into_owned()],
            env: Default::default(),
        })
    }
}

zed::register_extension!(ZedThemesExtension);
