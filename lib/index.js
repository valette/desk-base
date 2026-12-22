const actions      = require( './cl-rpc.js' ),
      cacheCleaner = require( './cacheCleaner.js' ),
      { CronJob }  = require( 'cron' ),
      { join }     = require( 'path' ),
      ms           = require( 'ms' ),
      os           = require( 'node:os' );

// base directory where all data files are (data, cache, actions, ..)
const rootDir = ( process.env.DESK_ROOTDIR || join( os.homedir(), 'desk' ) ).replace( /\/+$/, '' ) + '/';
actions.setRootDir( rootDir );
exports = module.exports = actions;

if ( process.env.DESK_SINGLE ) return;

const maxAge = ms( '30d' );

cacheCleaner.on( "log", message => actions.emit( "log", message ) );

CronJob.from( {

	cronTime: '0 0 ' + Math.floor( 5 * Math.random() ) + ' * * *',
	start: true,

	onTick: function () {

		cacheCleaner.cleanCache( join( rootDir, 'cache' ), maxAge );

	}

} );

// NW.js aborts inside Blink's ModuleRecordResolverImpl when require(esm)
// evaluates ESM-only packages such as node-ipc@14.
if ( process.versions && process.versions.nw ) return;

const ipc = require( 'node-ipc' ).default;

ipc.config.socketRoot = rootDir;
ipc.config.silent = true;
ipc.config.id = 'socket';

ipc.serve( function () {

	ipc.server.on( 'execute', async function( action, socket ) {

		const response = await actions.execute( action );
		ipc.server.emit( socket, 'action finished', response );

	} );

} );

ipc.server.start();
