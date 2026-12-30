
import * as url from 'url';
import auth from './Auth/auth.js';
import _ from 'lodash'
import { getCurrentDatasetVersion, writeProcessingReport, wipeGeneratedFilesAndResetProccessing, readTsvHeaders, readMapping } from '../util/filesAndDirectories.js'
import { getDataset, withMetadataState } from '../util/dataset.js';
import { getDwcdpVersion } from '../util/dwcdpVersion.js';

import {processDataset} from '../workers/supervisor.js'
import queue from 'async/queue.js';
import STEPS from '../enum/processingSteps.js'
import runningJobs from '../workers/runningJobs.js';
import { dwcQueue } from './dwc.js';
import { dwcDpQueue } from './dwcdp.js';
import { mappingReadiness } from '../validation/readiness.js';
import { isValidationRunning } from './validation.js';
import { currentStep } from '../util/jobStatus.js'

const q = queue(async (options) => {
    const id = options?.id;
    let job = runningJobs.get(id);
    job.summary = { createdBy: options?.createdBy};
    try {
        const version = await getCurrentDatasetVersion(id)
        //  let job = runningJobs.get(id);
        job.version = version;
        job.steps = job.steps.filter(j => j.status !== 'queued');


        const mapping = await readMapping(id, version);
        if (!mapping) {
            // should we just warn that no mapping was created? or should it throw?
            job.mapping = { samples: {}, taxa: {}, measurements: {} };
        } else {
            job.mapping = mapping;
        }
        console.log(`Start processing of dataset ${id}`)
        await processDataset(id, version, job)

    } catch (error) {
        console.log("There was an error")
        console.log(error)
       // job.steps.push({ status: 'failed', message: error?.message, time: Date.now() })
        // throw error
        // callback(error)
    }

}, 3)


const pushJob = async ({id, assignTaxonomy, user, skipSimiliarityPlots}) => {
    let version;

    let newJob = { id: id, processedBy: user?.userName, assignTaxonomy: assignTaxonomy, skipSimiliarityPlots: skipSimiliarityPlots, filesAvailable: [], steps: [{ status: 'queued', time: Date.now() }] }
    try {
        version = await getCurrentDatasetVersion(id);
       const existingReport = await getDataset(id, version);
       if(existingReport){
        newJob = {...existingReport, ...newJob}
       }
       /* if(existingReport?.sampleHeaders){
        newJob.sampleHeaders = existingReport.sampleHeaders
       }
       if(existingReport?.taxonHeaders){
        newJob.taxonHeaders = existingReport.taxonHeaders
       }
       if(existingReport?.files){
        newJob.files = existingReport.files
       } */
    } catch (error) {
        // ignore, it has not been processed before so there is no report
    }


    try {
        // in case the user starts the proceesing again 
       // let version = await getCurrentDatasetVersion(id);
        await wipeGeneratedFilesAndResetProccessing(id, version)
        delete newJob.dwc;
        delete newJob.dwcdp;
        delete newJob.metrics;
        runningJobs.set(id, newJob)
        q.push({ id: id, createdBy: user?.userName }, async (error, result) => {
            if (error) {
                console.log(error);
                let job = runningJobs.get(id);
                job.steps.push({ status: 'failed', message: 'unsupported format', time: Date.now() })
                await writeProcessingReport(id, job.version, job)
                runningJobs.delete(id)

                //runningJobs.set(id, {...runningJobs.get(id), status: 'failed'} )
                //  throw error
            } else {
                let job = runningJobs.get(id);
                if(job?.steps?.[job?.steps?.length -1]?.status !== 'failed'){
                    job.steps.push({ status: 'finished', time: Date.now() })
                }
                await writeProcessingReport(id, job.version, job)
                runningJobs.delete(id)
            }
        })
    } catch (error) {
        console.log(error)
        throw error
    }


}



const addPendingSteps = job => {
    const steps_ = job.steps;

    return [...steps_, ...Object.keys(STEPS).filter(s => (!job.unzip ? s !== 'extractArchive' : true) && (!job.assignTaxonomy ? s !== 'assignTaxonomy' : true) && !steps_.map(a => a?.name).includes(s)).map(k => STEPS[k])]
}

// Tells the client whether the term mapping step can be shown yet, and if not, whether a
// validation is still running or nothing is coming. Derived here rather than in getDataset,
// because pushJob spreads getDataset's result into the job and the job is written back as the
// report - a derived field added there would be persisted and go stale.
const withMappingState = (report, id) => {

    const { ready, missing } = mappingReadiness(report);

    return withMetadataState({
        ...report,
        mappingReady: ready,
        mappingMissing: missing,
        validationRunning: isValidationRunning(id)
    })
}

const getProcess = async (req, res) => {

    if (!req.params.id) {
        res.sendStatus(404);
    } else {

        
      //  console.log("Process request 1")
        // this will only find jobs that are being processed -will need
        const job = runningJobs.get(req.params.id);
      //  console.log("Process request 2")
        try {
            let version = req.params?.version;
            if (!version) {
                
                version = await getCurrentDatasetVersion(req.params.id);
               // console.log("Process request 3")
            }
            let report = await getDataset(req.params.id, version);
          //  console.log("Process request 4")

            // Which DwC-DP generation the generated package was written against - the export
            // page offers to regenerate one that predates the surrogate-key migration, and the
            // context dataset comes from here rather than from the /dwc-dp poll.
            if (report) {
                report.dwcdpVersion = await getDwcdpVersion(req.params.id, version, 'parquet');
            }

            if (job) {
                let data = { ...report, ...job, steps: addPendingSteps(job) };
              //  console.log("Process request 5")
                return withMappingState(data, req.params.id)
                // res.json(data);
            } else {
              //  console.log("Process request 6")

                if (report) {
                    return withMappingState(report, req.params.id);
                    //res.json(report)
                } else {
                    return null
                    //res.sendStatus(404)
                }
            }
        } catch (error) {
            console.log(error)
            throw error
        }


    }
}

export default (app) => {
    app.post("/dataset/:id/process", auth.userCanModifyDataset(), async function (req, res) {
        if (!req.params.id) {
            res.sendStatus(404);
        } else {
            try {
                // Make sure a job is not already running
                if (!runningJobs.has(req.params.id)) {
                    let assignTaxonomy = req?.query?.assignTaxonomy && (req?.query?.assignTaxonomy === true || req?.query?.assignTaxonomy === "true" )
                    let skipSimiliarityPlots = req?.query?.skipSimiliarityPlots && (req?.query?.skipSimiliarityPlots === true || req?.query?.skipSimiliarityPlots === "true" )
                    // Awaited, so the job is in runningJobs before the client is told to start
                    // polling. Unawaited, the 201 went out while pushJob was still clearing the
                    // previous run's files - and a poll arriving in that window found no running
                    // job and was answered from the report on disk, which still held the old
                    // steps. The client had just cleared them, so they reappeared.
                    // pushJob resolves once the job is queued, not once processing is done.
                    await pushJob({id:req.params.id, assignTaxonomy, user:req?.user, skipSimiliarityPlots} );
                    res.sendStatus(201)
                } else {
                    res.sendStatus(302)
                }

            } catch (error) {
                res.sendStatus(500)
            }

        }
    });

    app.get("/dataset/:id/process{/:version}", async function (req, res) {

        if (!req.params.id) {
            res.sendStatus(404);
        } else {

            try {
                 const report = await getProcess(req, res)
                    if (report) {
                        // the client polls this while validation is still writing the report,
                        // a proxy holding on to an early copy would hide the transition
                        res.set('Cache-Control', 'no-store')
                        res.json(report)
                    } else {
                        res.sendStatus(404)
                    }

            } catch (error) {
                console.log(error)
                res.sendStatus(404)
            }

        }
    });

    app.get("/dataset/:id/process-status", async function (req, res) {

        if (!req.params.id) {
            res.sendStatus(404);
        } else {

            try {
                 const running = runningJobs.has(req.params.id)
                 const report = await getProcess(req, res)
                    const step = currentStep(report?.steps, running)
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
    });
/*     app.get("/dataset/:id/process/:version?", async function (req, res) {

        if (!req.params.id) {
            res.sendStatus(404);
        } else {

            
          //  console.log("Process request 1")
            // this will only find jobs that are being processed -will need
            const job = runningJobs.get(req.params.id);
          //  console.log("Process request 2")
            try {
                let version = req.params?.version;
                if (!version) {
                    
                    version = await getCurrentDatasetVersion(req.params.id);
                   // console.log("Process request 3")
                }
                let report = await getDataset(req.params.id, version);
              //  console.log("Process request 4")

                if (job) {
                    let data = { ...report, ...job, steps: addPendingSteps(job) };
                  //  console.log("Process request 5")

                    res.json(data);
                } else {
                  //  console.log("Process request 6")

                    if (report) {
                        res.json(report)
                    } else {
                        res.sendStatus(404)
                    }
                }
            } catch (error) {
                console.log(error)
                res.sendStatus(404)
            }


        }
    }); */

    app.get("/running-processes", async (req, res) => {
        try {
            res.json({biom: q.running(), dwc:  dwcQueue.running(), dwcdp: dwcDpQueue.running()}) 
        } catch (error) {
            console.log(error)
            res.sendStatus(500)
        }
    })

    app.get("/running-jobs", async (req, res) => {
        try {
            res.json(Object.fromEntries(runningJobs.entries())) 
        } catch (error) {
            console.log(error)
            res.sendStatus(500)
        }
    })
}