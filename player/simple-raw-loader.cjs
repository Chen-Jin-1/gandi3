module.exports = function (source) {
  return `module.exports = ${JSON.stringify(source.toString('utf8'))};`;
};
