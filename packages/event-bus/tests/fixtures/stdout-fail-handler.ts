/**
 * A handler that reports its failure on STDOUT and exits non-zero — the shape
 * the celilo CLI has (its error rendering goes to stdout). The dispatcher must
 * still capture that text into the delivery's last_error.
 */
console.log('Error: Module not found: 5517');
process.exit(1);
