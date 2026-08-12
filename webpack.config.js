const path = require('path');

module.exports = {
    entry: './js/index.js',
    output: {
        filename: 'ds.js',
        path: path.resolve(__dirname, 'js'),
        // Allow the dev server to serve the bundle from memory at /js/ds.js
        publicPath: '/js/',
    },
    mode: 'development',
    devtool: 'source-map',
    devServer: {
        static: {
            directory: path.resolve(__dirname),  // serve repo root (index.html, assets/)
        },
        port: 3000,
        open: true,          // open browser automatically
        hot: true,           // hot module replacement
        watchFiles: ['js/**/*.js', 'index.html'],
    },
    module: {
        rules: [
            {
                test: /\.js$/,
                exclude: /node_modules/,
                use: {
                    loader: 'babel-loader',
                    options: {
                        presets: ['@babel/preset-env']
                    }
                }
            }
        ]
    }
};