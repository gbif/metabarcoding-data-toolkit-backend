import { getProcessingReport, writeProcessingReport, getMetadata, getCurrentDatasetVersion,  wipeGeneratedDwcDpFiles} from '../util/filesAndDirectories.js'
import { withMetadataState } from '../util/dataset.js';
import { metadataReadiness, metadataMissingMessage } from '../validation/readiness.js';
import { getDwcdpVersion } from '../util/dwcdpVersion.js';

import {getFileSize} from '../validation/files.js'
import config from '../config.js'
import auth from './Auth/auth.js';
import queue from 'async/queue.js';
import DWCDPSTEPS from '../enum/dwcDpSteps.js'
import runningJobs from '../workers/runningJobs.js';
import { createDwcDP} from '../workers/supervisor.js'
import { currentStep } from '../util/jobStatus.js'



 const q = queue(async (options) => {
    const {id, version} = options;
    let job = runningJobs.get(`${id}:dwcdp`);
    job.summary = {};
    try {
        job.version = version;
        job.steps = job.steps.filter(j => j.status !== 'queued');

        await createDwcDP(job.id, version, job)

    } catch (error) {
        console.log(error)
        
       throw error
    }

}, 3)

const pushJob = async (id, version, user) => {
    const dwcdpID = `${id}:dwcdp`
    runningJobs.set(dwcdpID, { id: id, version, createdBy: user?.userName, steps: [{ status: 'queued', time: Date.now() }] })
    // remove previously generated files
        await wipeGeneratedDwcDpFiles(id, version)
   
    try {
       
        q.push({ id: id, version }, async (error, result) => {
            if (error) {
                console.log(error);
                let job = runningJobs.get(dwcdpID);
                job.steps.push({ status: 'failed', message: error?.message || error, time: Date.now() })
                // see the same note in dwc.js - without this the failure never reaches any
                // response and a client polling for a terminal state waits forever
                try {
                    const report = await getProcessingReport(id, version);
                    if (report) {
                        report.dwcdp = job;
                        await writeProcessingReport(id, version, report)
                    }
                } catch (reportError) {
                    console.log(reportError)
                }
                runningJobs.delete(dwcdpID)
                //runningJobs.set(id, {...runningJobs.get(id), status: 'failed'} )
               // throw error
            } else {
                try {
                    let job = runningJobs.get(dwcdpID);
                job.steps.push({ status: 'finished', time: Date.now() })
                let report = await getProcessingReport(id, version);
                    let file = {
                        fileName:'dwc-dp.zip',
                        format: "DWCDP",
                        size: getFileSize(`${config.dataStorage}${id}/${version}/dwc-dp.zip`), 
                        mimeType: 'application/zip'
                    }

                    let parquetFile = {
                        fileName:'dwc-dp.parquet.zip',
                        format: "DWCDP_PARQUET",
                        size: getFileSize(`${config.dataStorage}${id}/${version}/dwc-dp.parquet.zip`), 
                        mimeType: 'application/zip'
                    }
                    // Filter out previously generated DWC 
                    report.filesAvailable = report.filesAvailable ?    [...report.filesAvailable.filter(f => !["DWCDP", "DWCDP_PARQUET"].includes(f?.format)), file, parquetFile] :[file, parquetFile]
                    report.dwcdp = job;
                
               
                await writeProcessingReport(id, version, report)
                runningJobs.delete(dwcdpID)
                } catch (error) {
                    console.log(error)
                }
                
            }
        })
    } catch (error) {
        console.log(error)
        throw error
    }
} 

const processDwcDP = async function (req, res) {

    console.log("processDwcDP")
    if (!req.params.id) {
      res.sendStatus(400);
    } else {
        try {
            let version = req?.query?.version;
            if(!version){
                version = await getCurrentDatasetVersion(req.params.id)
            } 
            console.log("Version "+version)
                // the data package embeds eml.xml the same way the archive does, and the copy
                // in converters/dwcdp.js only logs when it is not there - so an incomplete
                // metadata would silently produce a package with no EML at all
                const {ready, missing} = metadataReadiness(await getMetadata(req.params.id, version))
                if(!ready){
                    return res.status(400).json({message: metadataMissingMessage(missing), metadataMissing: missing})
                }
                // Make sure a job is not already running
                if(!runningJobs.has(`${req.params.id}:dwcdp`)){
                    console.log("Push job")
                    pushJob(req.params.id, version, req.user );
                    res.sendStatus(201)
                } else {
                    res.sendStatus(302)
                }
                     
           
           // console.log(eml)
           // res.sendStatus(201)
        } catch (error) {
            console.log(error)
            res.sendStatus(500)
        }
    }
  };


  const addPendingSteps = job => {
    const steps_ = job.steps;
    
    return [...steps_, ...Object.keys(DWCDPSTEPS).filter(s => !steps_.map(a => a?.name).includes(s)).map(k => DWCDPSTEPS[k])]
}



const getDwcDpProcess = async (req, res) => {
   
        // this will only find jobs that are being processed -will need
        const dwcdpID = `${req.params.id}:dwcdp`

        const job = runningJobs.get(dwcdpID);

        try {
            let version = req.params?.version;
            if(!version){
                version = await getCurrentDatasetVersion(req.params.id);
            } 
            let report = await getProcessingReport(req.params.id, version);
            const metadata = await getMetadata(req.params.id, version)

            if(!!metadata){
                report.metadata = metadata
            }
            // Which DwC-DP generation the package on disk was written against, so the export
            // page can offer to regenerate one that predates the surrogate-key migration.
            // null when no package exists yet.
            report.dwcdpVersion = await getDwcdpVersion(req.params.id, version, 'parquet');
            if (job) {
               
                let dwcdp = {...job, steps: addPendingSteps(job)};
                return withMetadataState({...report, dwcdp: dwcdp});
            } else {        
                return withMetadataState(report)
           
        }
        } catch (error) {
            console.log(error)
            throw error
            // res.sendStatus(404)
        }
        

    
}


export const dwcDpQueue = q;
export default  (app) => {
    app.post("/dataset/:id/dwc-dp", auth.userCanModifyDataset(), processDwcDP);


    app.get("/dataset/:id/dwc-dp{/:version}", async (req, res) => {
        if (!req.params.id) {
            res.sendStatus(404);
        } else {

            try {
                const report = await getDwcDpProcess(req, res)
                if(!!report){
                    res.json(report)
                } else {
                    res.sendStatus(404)
                }
            } catch (error) {
                console.log(error)
                res.sendStatus(404)
            }
            

        }
    })

    app.get("/dataset/:id/dwcdp-status", async (req, res) => {
        if (!req.params.id) {
            res.sendStatus(404);
        } else {

            try {
                const running = runningJobs.has(`${req.params.id}:dwcdp`)
                const report = await getDwcDpProcess(req, res)
                const step = currentStep(report?.dwcdp?.steps, running)
                if (step) {
                    res.json(step)
                } else {
                    res.sendStatus(404)
                }
            } catch (error) {
                console.log(error)
                res.sendStatus(404)
            }
            

        }
    })


}