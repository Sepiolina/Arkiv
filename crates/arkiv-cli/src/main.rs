use std::path::PathBuf;
use std::process;
use std::time::Instant;

use clap::{Parser, Subcommand};
use arkiv_core::{ScanOptions, Scanner};

#[derive(Parser, Debug)]
#[command(
    name = "arkiv-cli",
    version = "0.1.0",
    about = "Arkiv High-Performance File Manager & Deduplication CLI"
)]
struct Cli {
    #[command(subcommand)]
    command: Commands,
}

#[derive(Subcommand, Debug)]
enum Commands {
    /// Scan a directory, compute file SHA-256 integrity hashes, and detect duplicates
    Scan {
        /// Directory or volume path to scan
        path: PathBuf,

        /// Path to custom index cache file (defaults to <path>/.arkiv_cache.json)
        #[arg(short, long)]
        cache: Option<PathBuf>,

        /// Automatically generate image thumbnails during scan
        #[arg(short, long)]
        thumbs: bool,

        /// Maximum dimension for generated thumbnails in pixels (default: 256)
        #[arg(long, default_value_t = 256)]
        thumb_size: u32,

        /// Output results as JSON
        #[arg(long)]
        json: bool,
    },
}

fn format_bytes(bytes: u64) -> String {
    const KB: u64 = 1024;
    const MB: u64 = KB * 1024;
    const GB: u64 = MB * 1024;

    if bytes >= GB {
        format!("{:.2} GB", bytes as f64 / GB as f64)
    } else if bytes >= MB {
        format!("{:.2} MB", bytes as f64 / MB as f64)
    } else if bytes >= KB {
        format!("{:.2} KB", bytes as f64 / KB as f64)
    } else {
        format!("{} B", bytes)
    }
}

fn main() {
    let cli = Cli::parse();

    match cli.command {
        Commands::Scan {
            path,
            cache,
            thumbs,
            thumb_size,
            json,
        } => {
            if !path.exists() {
                eprintln!("Error: Target path does not exist: {}", path.display());
                process::exit(1);
            }

            let options = ScanOptions {
                cache_path: cache,
                generate_thumbs: thumbs,
                thumbs_dir: None,
                thumb_size,
            };

            let start = Instant::now();
            let mut scanner = Scanner::new(options);

            match scanner.scan(&path) {
                Ok(stats) => {
                    let elapsed = start.elapsed();

                    if json {
                        let output = serde_json::json!({
                            "path": path.display().to_string(),
                            "stats": stats,
                            "elapsed_ms": elapsed.as_millis(),
                        });
                        println!("{}", serde_json::to_string_pretty(&output).unwrap());
                    } else {
                        println!("==================================================");
                        println!("  Arkiv File & Redundancy Scan Report");
                        println!("==================================================");
                        println!("Target Path:            {}", path.display());
                        println!("Files Scanned:          {}", stats.files_scanned);
                        println!("Files Hashed:           {}", stats.files_hashed);
                        println!("Files Skipped (Cached): {}", stats.files_skipped);
                        println!("Total Size:             {}", format_bytes(stats.total_bytes));
                        println!("Hashed Volume:          {}", format_bytes(stats.hashed_bytes));
                        println!("Duplicates Detected:    {}", stats.duplicates_found);
                        if thumbs {
                            println!("Thumbnails Processed:   {}", stats.thumbnails_processed);
                        }
                        println!("Elapsed Time:           {:.2?}", elapsed);
                        println!("==================================================");
                        if stats.files_hashed == 0 && stats.files_scanned > 0 {
                            println!("✓ All files verified via cache. 0 files re-hashed.");
                        }
                    }
                }
                Err(err) => {
                    eprintln!("Scan failed: {}", err);
                    process::exit(1);
                }
            }
        }
    }
}
