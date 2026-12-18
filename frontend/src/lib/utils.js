/**
 * Utility function to merge Tailwind CSS classes.
 * @param {...string} inputs - Class strings to merge
 * @returns {string} Merged class string
 */
function cn(...inputs) {
  return inputs.filter(Boolean).join(" ");
}

module.exports = {
  cn,
};
