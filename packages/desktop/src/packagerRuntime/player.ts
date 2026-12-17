import {mountPlayer} from '@gandi-packager/player';
import {createGandiDriver} from '@gandi-packager/gandi-runtime';
import {buildExtensionServiceURLs} from './buildConfig';
import {createOfficialExtensionServiceIntegration} from './officialExtensionServices';

mountPlayer(createGandiDriver({
    setup(context) {
        return createOfficialExtensionServiceIntegration({
            vm: context.vm,
            configuredURLs: buildExtensionServiceURLs()
        });
    }
}));
